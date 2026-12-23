// `pnpm check`: the one command that says whether a change is correct.
// Regenerates the route tree, then runs the type check, format check, lint, and tests in
// order and prints only what failed.
// A step that runs too long is stopped and fails (LIMIT_MINUTES).
// The timing gates are not part of it; `pnpm test:perf` runs them.
// `pnpm check:fast` (`--fast`) skips the browser tests, and the server's tests
// unless the branch changes something they load (scripts/server-tests.ts);
// agents run it when they finish a change. Run the full `pnpm check` before a PR.
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnPlan } from "./command.ts";
import { runsInCi } from "./ci.ts";
import { limitedRun } from "./limited-run.ts";
import { RUNNING_FILE } from "./flaky/results.ts";
import { changedSinceMain, needsServerTests } from "./server-tests.ts";

/** A command `pnpm exec` runs, in `cwd` (from the repo root) when given. */
export type Step = {
  readonly name: string;
  readonly command: readonly string[];
  readonly cwd?: string;
};

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * Writes the tests that failed to a file, for the CI step that records flaky
 * tests and for `pnpm flaky:observe` (docs/agents/testing.md, 測試偶爾失敗).
 */
const FAILED_TESTS_REPORTER = ["--reporter", "./scripts/flaky/reporter.ts"];

/** Shown when tests fail locally; CI records flaky tests itself. */
const OBSERVE_HINT =
  "A failing test your change has nothing to do with? Do not chase it: before you run the tests again, run\n" +
  '  pnpm flaky:observe --note "<一兩句：為什麼看起來無關、順手看到的線索>" "<part of the test name>"\n' +
  "It runs the test alone and, if it passes, records it on the test's flaky issue (docs/agents/testing.md, 本機遇到時).";

/** Shown right below the format step's output, in CI too: oxfmt does not know this repo's command. */
const FORMAT_HINT = "Run `pnpm format` to fix it, then run this check again.";

/**
 * How long one step may run before it counts as stuck. The slowest step is the
 * tests: in 40 CI runs (2026-12) the whole check took 64 to 148 seconds, on an
 * idle machine it takes about 90, and at load 30 (16 cores) about 180. Ten
 * minutes is over three times the slowest of those, and still ends before the
 * CI job's own 15 minutes, so the report gets printed there too.
 * KUSHI_CHECK_LIMIT_MINUTES overrides it on a very slow machine.
 */
const LIMIT_MINUTES = 10;

const MAX_LIMIT_MINUTES = 24 * 60;

/** The limit KUSHI_CHECK_LIMIT_MINUTES asks for, or why its value is no good. */
export const limitFromEnv = (
  value: string | undefined,
):
  | { readonly ok: true; readonly minutes: number }
  | { readonly ok: false; readonly reason: string } => {
  if (value === undefined || value === "") return { ok: true, minutes: LIMIT_MINUTES };
  const minutes = Number(value);
  return minutes > 0 && minutes <= MAX_LIMIT_MINUTES
    ? { ok: true, minutes }
    : {
        ok: false,
        reason: `KUSHI_CHECK_LIMIT_MINUTES is "${value}"; use a number of minutes above 0, up to ${MAX_LIMIT_MINUTES}.`,
      };
};

export const STEPS: readonly Step[] = [
  // Route files under apps/web/src/app/routes/ define the typed route tree;
  // regenerate it first so the type check never sees a stale routeTree.gen.ts.
  // tsr reads apps/web/tsr.config.json, so it runs in the app's folder.
  { name: "routes", command: ["tsr", "generate"], cwd: "apps/web" },
  { name: "typecheck", command: ["tsc", "-b", "--pretty", "false"] },
  // The PostToolUse hook formats only files an agent changes with Edit or
  // Write; a file changed from the shell, in a merge, or by hand skips it.
  // Checking the whole repo catches those (it takes well under a second).
  { name: "format", command: ["oxfmt", "--check"] },
  { name: "lint", command: ["oxlint", "--type-aware", "--format", "agent"] },
  // An exhaustive switch's default must be unreachable(...); oxlint's rule
  // cannot allow that one default, so this script filters its report.
  { name: "switch-defaults", command: ["node", "scripts/switch-defaults.ts"] },
  // The timing gates (`*.perf.test.ts`, the `perf` project) depend on how
  // busy the machine is, so they run in `pnpm test:perf` instead.
  {
    name: "test",
    command: [
      "vitest",
      "run",
      "--project",
      "node",
      "--project",
      "server",
      "--project",
      "browser",
      "--reporter",
      "agent",
      ...FAILED_TESTS_REPORTER,
    ],
  },
];

/** The steps of `pnpm check:fast`, with the server's tests or without. */
export const fastSteps = ({ serverTests }: { readonly serverTests: boolean }): readonly Step[] =>
  STEPS.map((step) =>
    step.name === "test"
      ? {
          ...step,
          command: [
            "vitest",
            "run",
            "--project",
            "node",
            ...(serverTests ? ["--project", "server"] : []),
            "--reporter",
            "agent",
            ...FAILED_TESTS_REPORTER,
          ],
        }
      : step,
  );

export type StepResult = {
  readonly step: Step;
  readonly ok: boolean;
  readonly output: string;
  /** Set when the step ran into the limit: the limit, and the test files running then. */
  readonly stopped?: { readonly limitMinutes: number; readonly running: readonly string[] };
};

const MAX_LINES_PER_STEP = 150;
const LAST_LINES_OF_STOPPED_STEP = 20;

/** The test files the reporter says are running (scripts/flaky/reporter.ts). */
const runningTestFiles = async (): Promise<readonly string[]> => {
  try {
    return (await readFile(RUNNING_FILE, "utf8")).split("\n").filter((line) => line !== "");
  } catch {
    // Vitest had not started its first test file, or the step runs no tests.
    return [];
  }
};

const run = async (step: Step, limitMinutes: number): Promise<StepResult> => {
  await rm(RUNNING_FILE, { force: true });
  const [bin = "", ...args] = step.command;
  const plan = spawnPlan(process.platform, "pnpm", ["exec", bin, ...args]);
  const { code, output, timedOut } = await limitedRun(plan, {
    limitMs: limitMinutes * 60_000,
    cwd: join(ROOT, step.cwd ?? ""),
    env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" },
  });
  if (!timedOut) return { step, ok: code === 0, output };
  return { step, ok: false, output, stopped: { limitMinutes, running: await runningTestFiles() } };
};

const truncate = (text: string): string => {
  const lines = text.trim().split("\n");
  if (lines.length <= MAX_LINES_PER_STEP) return lines.join("\n");
  const hidden = lines.length - MAX_LINES_PER_STEP;
  return [...lines.slice(0, MAX_LINES_PER_STEP), `… ${hidden} more lines`].join("\n");
};

/** What a failed step has to say: its output or, when it was stopped, where it was stuck. */
const details = ({ step, output, stopped }: StepResult): string => {
  if (stopped === undefined) {
    return step.name === "format" ? `${truncate(output)}\n${FORMAT_HINT}` : truncate(output);
  }
  const { limitMinutes, running } = stopped;
  const lastLines = output.trim().split("\n").slice(-LAST_LINES_OF_STOPPED_STEP).join("\n");
  return [
    `Stopped: it ran for over ${limitMinutes} minutes, so it was most likely stuck. ` +
      "On a very slow machine, set KUSHI_CHECK_LIMIT_MINUTES to a higher limit.",
    ...(step.name !== "test"
      ? []
      : running.length === 0
        ? ["No test file was running: Vitest was starting up or shutting down."]
        : ["Test files running when it was stopped:", ...running.map((file) => `  ${file}`)]),
    ...(lastLines === "" ? ["It had printed nothing."] : ["The last lines it printed:", lastLines]),
  ].join("\n");
};

/** The report `pnpm check` prints: one line when everything passes, otherwise each failure's output. */
export const report = (results: readonly StepResult[], name = "pnpm check", ci = false): string => {
  const failed = results.filter((result) => !result.ok);
  if (failed.length === 0) {
    return `${name} passed (${results.map((result) => result.step.name).join(", ")})`;
  }
  const sections = failed.map(
    (result) =>
      `✗ ${result.step.name} failed (pnpm exec ${result.step.command.join(" ")})\n` +
      details(result),
  );
  const names = failed.map((result) => result.step.name).join(", ");
  // A run that was stopped wrote no list of failed tests for flaky:observe to read.
  const testsFailed = failed.some(({ step, stopped }) => step.name === "test" && !stopped);
  const hints = !ci && testsFailed ? [OBSERVE_HINT] : [];
  return [...sections, ...hints, `${name} failed: ${names}`].join("\n\n");
};

const main = async (): Promise<void> => {
  const limit = limitFromEnv(process.env["KUSHI_CHECK_LIMIT_MINUTES"]);
  if (!limit.ok) {
    process.stderr.write(`${limit.reason}\n`);
    process.exitCode = 1;
    return;
  }
  const fast = process.argv.includes("--fast");
  const results: StepResult[] = [];
  const serverTests = !fast || needsServerTests(changedSinceMain(ROOT));
  const steps = fast ? fastSteps({ serverTests }) : STEPS;
  for (const step of steps) results.push(await run(step, limit.minutes));
  const ok = results.every((result) => result.ok);
  const name = fast ? "pnpm check:fast" : "pnpm check";
  (ok ? process.stdout : process.stderr).write(
    `${report(results, name, runsInCi(process.env["CI"]))}\n`,
  );
  if (!serverTests) {
    process.stdout.write("Server tests skipped: this branch changes nothing they load.\n");
  }
  process.exitCode = ok ? 0 : 1;
};

if (import.meta.main) await main();
