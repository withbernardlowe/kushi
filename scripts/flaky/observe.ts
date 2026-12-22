// `pnpm flaky:observe --note "<why it seems unrelated>" [part of a test name…]`:
// passes on tests that failed in the last local `pnpm check` though the change
// at hand did not cause it, so whoever fixes flaky tests later has the
// evidence. Runs them again on their own; each that passes is recorded on its
// `flaky` issue (scripts/flaky/decide.ts). One that fails again is not
// recorded: it is more likely broken than flaky. See docs/agents/testing.md
// (測試偶爾失敗).
import { spawn, spawnSync } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { spawnPlan } from "../command.ts";
import { decideObservation } from "./decide.ts";
import { comment, createIssue, fetchIssues } from "./github.ts";
import { parseResults, RESULTS_FILE, type ResultsFile, type RetriedTest } from "./results.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const RERUN_FILE = `${RESULTS_FILE}.rerun`;

const USAGE =
  'Usage: pnpm flaky:observe --note "<why it seems unrelated, and any clue>" ["<part of a test name>" …]';

/** The failed tests whose full name holds any of `parts`; all of them when there are none. */
export const chosen = (
  tests: readonly RetriedTest[],
  parts: readonly string[],
): readonly RetriedTest[] =>
  parts.length === 0
    ? tests
    : tests.filter((test) => parts.some((part) => test.fullName.includes(part)));

/** The issues are public: paths in an error lose this checkout's and this person's folder. */
export const withoutLocalPaths = (text: string, root: string, home: string): string =>
  text
    .replaceAll(root, "")
    .replaceAll(root.replace(/[\\/]$/, ""), ".")
    .replaceAll(home, "~");

const readResults = async (path: string): Promise<ResultsFile> => {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    throw new Error(`No test results at ${path}. Run pnpm check first.`);
  }
  const parsed = parseResults(text);
  if (!parsed.ok) throw new Error(`${path} is unreadable: ${parsed.reason}`);
  return parsed.file;
};

/** Runs the files of `tests` again, on their own; the full names of the tests that failed. */
const rerun = async (tests: readonly RetriedTest[]): Promise<ReadonlySet<string>> => {
  const files = [...new Set(tests.map((test) => test.fullName.split(" > ")[0] ?? ""))];
  const browser = tests.find((test) => test.browser !== null)?.browser;
  const reporter = "./scripts/flaky/reporter.ts";
  const plan = spawnPlan(process.platform, "pnpm", [
    ...["exec", "vitest", "run", ...files],
    ...["--reporter", "agent", "--reporter", reporter],
  ]);
  await rm(RERUN_FILE, { force: true });
  const { code, output } = await new Promise<{ code: number | null; output: string }>(
    (resolve, reject) => {
      const child = spawn(plan.command, plan.args, {
        cwd: ROOT,
        shell: plan.shell,
        env: {
          ...process.env,
          KUSHI_FLAKY_RESULTS: RERUN_FILE,
          ...(browser == null ? {} : { KUSHI_TEST_BROWSER: browser }),
        },
      });
      let printed = "";
      child.stdout.on("data", (chunk: Buffer) => (printed += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (printed += chunk.toString()));
      child.on("error", reject);
      child.on("close", (exitCode) => resolve({ code: exitCode, output: printed }));
    },
  );
  // A file that fails to load, or is gone, fails the run without a failed test.
  const failed = code === 0 ? [] : (await readResults(RERUN_FILE)).tests;
  await rm(RERUN_FILE, { force: true });
  if (code !== 0 && failed.length === 0)
    throw new Error(`Running the tests again did not work, so nothing is recorded:\n${output}`);
  return new Set(failed.map((test) => test.fullName));
};

const git = (...args: string[]): string => {
  const { status, stdout, stderr } = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
  if (status !== 0) throw new Error(`git ${args.join(" ")} failed: ${stderr}`);
  return stdout.trim();
};

const main = async (): Promise<void> => {
  const { values, positionals } = parseArgs({
    options: { note: { type: "string" } },
    allowPositionals: true,
  });
  const note = values.note?.trim() ?? "";
  if (note === "") throw new Error(USAGE);
  const results = await readResults(RESULTS_FILE);
  const tests = chosen(results.tests, positionals);
  if (tests.length === 0) {
    const names = results.tests.map((test) => `  ${test.fullName}`).join("\n");
    throw new Error(
      names === ""
        ? "No test failed in the last pnpm check."
        : `No failed test has that name. These failed:\n${names}`,
    );
  }
  const failing = await rerun(tests);
  const again = tests.filter((test) => failing.has(test.fullName));
  for (const test of again)
    process.stdout.write(`Not recorded, it failed again on its own: ${test.fullName}\n`);
  if (again.length > 0) process.exitCode = 1;
  const passed = tests.filter((test) => !failing.has(test.fullName));
  if (passed.length === 0) return;

  const issues = await fetchIssues();
  const changed = git("diff", "--name-only", git("merge-base", "origin/main", "HEAD"));
  for (const test of passed) {
    const action = decideObservation(
      {
        test: {
          ...test,
          errors: test.errors.map((error) => withoutLocalPaths(error, ROOT, homedir())),
        },
        note: withoutLocalPaths(note, ROOT, homedir()),
        branch: git("branch", "--show-current"),
        commit: git("rev-parse", "HEAD"),
        changed: changed === "" ? [] : changed.split("\n"),
        finishedAt: results.finishedAt,
        load: results.load,
      },
      issues,
    );
    const url =
      action._tag === "Comment"
        ? await comment(action.issue, action.body)
        : await createIssue(action);
    process.stdout.write(`Recorded: ${test.fullName}\n  ${url}\n`);
  }
};

if (import.meta.main) {
  await main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
