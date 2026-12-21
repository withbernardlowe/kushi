// The CI step after the tests (.github/workflows/check.yml): reads the tests
// that needed a retry (scripts/flaky/reporter.ts wrote them), fetches the
// `flaky` issues with `gh`, decides what to do about them
// (scripts/flaky/decide.ts), writes the job summary and carries out the
// actions with `gh`. It only warns when something goes wrong: recording a
// flaky test must never turn the job red itself.
import { spawn } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import { isRecord } from "../../packages/core/src/lib/record/index.ts";
import {
  type Action,
  decide,
  type FlakyIssue,
  issueFor,
  markedTests,
  type RunInfo,
} from "./decide.ts";
import { parseResults, RESULTS_FILE, type RetriedTest } from "./results.ts";

const env = (name: string): string | undefined => {
  const value = process.env[name];
  return value === undefined || value === "" ? undefined : value;
};

/** The run, from the variables GitHub Actions sets and the workflow passes. */
const runInfo = (): RunInfo => ({
  url: `${env("GITHUB_SERVER_URL") ?? "https://github.com"}/${env("GITHUB_REPOSITORY") ?? ""}/actions/runs/${env("GITHUB_RUN_ID") ?? ""}`,
  // A PR's branch; on a push, the branch pushed to.
  branch: env("GITHUB_HEAD_REF") ?? env("GITHUB_REF_NAME") ?? "",
  // The workflow passes a PR's head: GITHUB_SHA is GitHub's merge commit.
  commit: env("KUSHI_COMMIT_SHA") ?? env("GITHUB_SHA") ?? "",
  screenshots: env("KUSHI_SCREENSHOTS_URL") ?? null,
  now: new Date(),
});

const warn = (message: string): void => {
  process.stdout.write(`::warning title=Flaky tests::${message}\n`);
};

/** Runs `gh` with the given stdin, resolving to its stdout; rejects when it fails. */
const gh = (args: readonly string[], input?: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const repo = env("GITHUB_REPOSITORY");
    const child = spawn("gh", repo === undefined ? args : [...args, "--repo", repo], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(`gh ${args[0]} ${args[1]} exited with ${code}: ${stderr.trim()}`));
    });
    child.stdin.end(input ?? "");
  });

const strings = (value: unknown, field: string): string[] =>
  Array.isArray(value)
    ? value.flatMap((item) => {
        const text: unknown = isRecord(item) ? item[field] : undefined;
        return typeof text === "string" ? [text] : [];
      })
    : [];

/** An issue as `gh issue list --json` prints it, or undefined when it is not one. */
const parseIssue = (value: unknown): FlakyIssue | undefined => {
  if (!isRecord(value)) return undefined;
  const { number, state, body, labels, closedAt, comments } = value;
  if (typeof number !== "number" || typeof body !== "string") return undefined;
  return {
    number,
    state: state === "OPEN" ? "open" : "closed",
    body,
    labels: strings(labels, "name"),
    closedAt: typeof closedAt === "string" && closedAt !== "" ? new Date(closedAt) : null,
    comments: Array.isArray(comments)
      ? comments.flatMap((comment: unknown) => {
          if (!isRecord(comment)) return [];
          const { body: text, createdAt } = comment;
          if (typeof text !== "string" || typeof createdAt !== "string") return [];
          return [{ body: text, createdAt: new Date(createdAt) }];
        })
      : [],
  };
};

/**
 * Every issue labelled `flaky`, open and closed. `gh` returns the first 100
 * comments of each, which is more than a flaky issue gathers before it is
 * fixed. Past that the newest records go uncounted, but an issue still
 * waiting for triage with 100 comments has long reached the threshold for
 * `ready-for-agent`, unless a person put `needs-triage` back on purpose.
 */
const fetchIssues = async (): Promise<FlakyIssue[]> => {
  const json = await gh([
    "issue",
    "list",
    "--label",
    "flaky",
    "--state",
    "all",
    "--limit",
    "500",
    "--json",
    "number,state,body,labels,closedAt,comments",
  ]);
  const list: unknown = JSON.parse(json);
  if (!Array.isArray(list)) throw new Error("gh issue list printed no list");
  return list.map((item: unknown, index) => {
    const issue = parseIssue(item);
    if (issue === undefined) throw new Error(`gh issue list: item ${index} is not an issue`);
    return issue;
  });
};

const comment = async (issue: number, body: string): Promise<void> => {
  await gh(["issue", "comment", String(issue), "--body-file", "-"], body);
};

/** What carrying out an action needs to know beyond the action itself. */
type Context = { readonly tests: readonly RetriedTest[]; readonly run: RunInfo };

/**
 * Opens the issue an OpenIssue action asks for, then comments its first
 * record. The Chromium and Firefox jobs run side by side, so the other job may
 * have opened the issue since this one fetched the list: look again first,
 * and if it is there, decide again for this test on the new list, so the
 * record lands there with the same reopen and relabel rules as any other.
 */
const openIssue = async (
  action: Extract<Action, { _tag: "OpenIssue" }>,
  context: Context,
): Promise<void> => {
  const [fullName] = markedTests(action.body);
  const issues = await fetchIssues();
  if (fullName !== undefined && issueFor(fullName, issues) !== undefined) {
    const tests = context.tests.filter(
      (test) => test.outcome === "flaky" && test.fullName === fullName,
    );
    // The issue is in the list now, so this decides no OpenIssue again.
    for (const next of decide({ tests, run: context.run, issues }).actions)
      await carryOut(next, context);
    return;
  }
  const labels = action.labels.flatMap((label) => ["--label", label]);
  const url = await gh(
    ["issue", "create", "--title", action.title, "--body-file", "-", ...labels],
    action.body,
  );
  const number = /\/issues\/(\d+)\s*$/.exec(url)?.[1];
  if (number === undefined) throw new Error(`gh issue create printed no issue URL: ${url}`);
  await comment(Number(number), action.comment);
};

const carryOut = async (action: Action, context: Context): Promise<void> => {
  switch (action._tag) {
    case "Comment":
      return comment(action.issue, action.body);
    case "OpenIssue":
      return openIssue(action, context);
    case "Reopen":
      await gh(["issue", "reopen", String(action.issue)]);
      return;
    case "Relabel":
      await gh([
        "issue",
        "edit",
        String(action.issue),
        ...action.add.flatMap((label) => ["--add-label", label]),
        ...action.remove.flatMap((label) => ["--remove-label", label]),
      ]);
      return;
  }
};

const describeAction = (action: Action): string =>
  action._tag === "OpenIssue" ? `opening "${action.title}"` : `${action._tag} on #${action.issue}`;

const main = async (): Promise<void> => {
  let text: string;
  try {
    text = await readFile(RESULTS_FILE, "utf8");
  } catch {
    // The tests never ran to the end (an earlier step failed): nothing to record.
    process.stdout.write(
      `No ${RESULTS_FILE}; the tests did not finish, so there is nothing to record.\n`,
    );
    return;
  }
  const parsed = parseResults(text);
  if (!parsed.ok) {
    warn(`${RESULTS_FILE} is unreadable: ${parsed.reason}`);
    return;
  }
  if (parsed.tests.length === 0) return;
  let issues: FlakyIssue[] | undefined;
  try {
    issues = await fetchIssues();
  } catch (error) {
    // Still list the tests in the summary, but record nothing: with no list
    // to match against, CI would open duplicates of the issues it has.
    warn(`Fetching the flaky issues failed, so nothing is recorded on them: ${String(error)}`);
  }
  const context: Context = { tests: parsed.tests, run: runInfo() };
  const { actions, summary } = decide({ ...context, issues: issues ?? [] });
  if (summary !== "") {
    const summaryFile = env("GITHUB_STEP_SUMMARY");
    if (summaryFile === undefined) process.stdout.write(summary);
    else await appendFile(summaryFile, summary);
  }
  if (issues === undefined) return;
  // One after another: a Reopen comes before the Comment on the same issue.
  for (const action of actions) {
    try {
      await carryOut(action, context);
      process.stdout.write(`Done: ${describeAction(action)}\n`);
    } catch (error) {
      warn(`${describeAction(action)} failed: ${String(error)}`);
    }
  }
};

if (import.meta.main) {
  await main().catch((error: unknown) => {
    warn(`Listing the flaky tests failed: ${String(error)}`);
  });
}
