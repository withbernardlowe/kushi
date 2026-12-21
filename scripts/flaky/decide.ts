// What CI does about the tests that needed a retry (#255): which flaky issues
// to comment on, open, reopen or relabel, and what to write in the job
// summary. Pure: scripts/flaky/record.ts fetches the issues with `gh`, calls
// decide, then carries out the actions and writes the summary.
import type { RetriedTest } from "./results.ts";

/**
 * The CI run the tests ran in.
 *
 * - `url`: the run's page on GitHub.
 * - `branch`: the PR's branch, or `main`.
 * - `commit`: the commit tested (a PR's head, not GitHub's merge commit).
 * - `browser`: the job's browser, `chromium` or `firefox`.
 * - `screenshots`: the link to the failure-screenshot artifact, or null
 *   when the run uploaded none.
 * - `now`: when the step runs; CI records count back from it.
 */
export type RunInfo = {
  readonly url: string;
  readonly branch: string;
  readonly commit: string;
  readonly browser: string;
  readonly screenshots: string | null;
  readonly now: Date;
};

/** A comment on a flaky issue: CI's own records carry a marker in `body`. */
export type IssueComment = {
  readonly body: string;
  readonly createdAt: Date;
};

/**
 * An issue labelled `flaky`, open or closed, as GitHub has it. Its body
 * carries the full name of the test it tracks in a marker; its comments
 * include CI's earlier records.
 */
export type FlakyIssue = {
  readonly number: number;
  readonly state: "open" | "closed";
  readonly body: string;
  readonly labels: readonly string[];
  readonly comments: readonly IssueComment[];
};

/** Something CI does on GitHub. */
export type Action =
  | { readonly _tag: "Comment"; readonly issue: number; readonly body: string }
  | {
      readonly _tag: "OpenIssue";
      readonly title: string;
      readonly body: string;
      readonly labels: readonly string[];
    }
  | { readonly _tag: "Reopen"; readonly issue: number }
  | {
      readonly _tag: "Relabel";
      readonly issue: number;
      readonly add: readonly string[];
      readonly remove: readonly string[];
    };

export type DecideInput = {
  readonly tests: readonly RetriedTest[];
  readonly run: RunInfo;
  readonly issues: readonly FlakyIssue[];
};

/**
 * The actions in the order to carry them out, and the job summary in
 * Markdown: empty when there is nothing to say.
 */
export type Decision = {
  readonly actions: readonly Action[];
  readonly summary: string;
};

/** How many lines of an error message the summary shows. */
const MAX_ERROR_LINES = 40;

const cut = (message: string): string => {
  const lines = message.split("\n");
  if (lines.length <= MAX_ERROR_LINES) return message;
  const hidden = lines.length - MAX_ERROR_LINES;
  return [...lines.slice(0, MAX_ERROR_LINES), `… ${hidden} more lines`].join("\n");
};

/** A fenced code block, its fence longer than any run of backticks inside. */
const codeBlock = (text: string): string => {
  const longest = Math.max(0, ...Array.from(text.matchAll(/`+/g), ([run]) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}text\n${text}\n${fence}`;
};

const flakySection = (test: RetriedTest): string =>
  [
    `### \`${test.fullName}\``,
    test.browser === null ? `project：${test.project}` : `瀏覽器：${test.browser}`,
    codeBlock(test.errors.map(cut).join("\n\n")),
  ].join("\n\n");

export const decide = ({ tests }: DecideInput): Decision => {
  const flaky = tests.filter((test) => test.outcome === "flaky");
  if (flaky.length === 0) return { actions: [], summary: "" };
  const summary = [
    "## 不穩的測試",
    `這次 run 有 ${flaky.length} 個測試第一次失敗，重試後才通過。`,
    ...flaky.map(flakySection),
  ].join("\n\n");
  return { actions: [], summary: `${summary}\n` };
};
