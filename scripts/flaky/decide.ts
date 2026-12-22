// What CI does about the tests that needed a retry (#255): which flaky issues
// to comment on, open, reopen or relabel, and what to write in the job
// summary, for the tests that passed on their retry and for the ones that
// failed it but have a flaky issue (#258). Pure: scripts/flaky/record.ts
// fetches the issues with `gh`, calls decide, then carries out the actions
// and writes the summary.
import type { RetriedTest } from "./results.ts";

/**
 * The CI run the tests ran in.
 *
 * - `url`: the run's page on GitHub.
 * - `branch`: the PR's branch, or `main`.
 * - `commit`: the commit tested (a PR's head, not GitHub's merge commit).
 * - `screenshots`: the link to the failure-screenshot artifact, or null
 *   when the run uploaded none.
 * - `now`: when the step runs; CI records count back from it.
 */
export type RunInfo = {
  readonly url: string;
  readonly branch: string;
  readonly commit: string;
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
  /** When it was last closed; null when it never was, or is not known. */
  readonly closedAt: Date | null;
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
      /** The first record, to comment on the new issue right after opening it. */
      readonly comment: string;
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

/**
 * The marker in a flaky issue's body that names a test it tracks: an HTML
 * comment, so the issue shows only the human text. Its full name is the one
 * RetriedTest has; the browser is never part of it. An issue about several
 * tests with one cause carries one marker for each.
 */
export const testMarker = (fullName: string): string => `<!-- kushi-flaky-test: ${fullName} -->`;

const TEST_MARKER = /<!-- kushi-flaky-test: (.+?) -->/g;

/** The full names of the tests an issue's body marks. */
export const markedTests = (body: string): string[] =>
  Array.from(body.matchAll(TEST_MARKER), ([, fullName = ""]) => fullName);

/**
 * What a CI record on a flaky issue says happened: `flaky` when the test
 * passed on its retry, `failed` when the retry failed too.
 */
export type RecordKind = RetriedTest["outcome"];

/**
 * The marker that opens each comment CI leaves on a flaky issue, so its
 * records can be told apart from what people write, and counted.
 */
export const recordMarker = (kind: RecordKind): string => `<!-- kushi-flaky-record: ${kind} -->`;

const RECORD_MARKER = /^<!-- kushi-flaky-record: (flaky|failed) -->/;

/** The kind of CI record a comment is, or undefined when a person wrote it. */
export const recordKind = (body: string): RecordKind | undefined => {
  const kind = RECORD_MARKER.exec(body)?.[1];
  return kind === "flaky" || kind === "failed" ? kind : undefined;
};

/**
 * The marker that opens a local observation (scripts/flaky/observe.ts). Not a
 * CI record, so recordKind does not know it and it never counts towards the
 * threshold: locally a failure may come from half-finished work, and one busy
 * machine can fail the same test many times in an hour.
 */
export const LOCAL_MARKER = "<!-- kushi-flaky-record: local -->";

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
  [`### \`${test.fullName}\``, where(test), codeBlock(test.errors.map(cut).join("\n\n"))].join(
    "\n\n",
  );

const where = (test: RetriedTest): string =>
  test.browser === null ? `project：${test.project}` : `瀏覽器：${test.browser}`;

/** One record of a run on an issue: what happened, where, and the errors. */
const record = (kind: RecordKind, tests: readonly RetriedTest[], run: RunInfo): string =>
  [
    recordMarker(kind),
    kind === "flaky" ? "CI 遇到一次：第一次失敗，重試後才通過。" : "CI 遇到一次：重試後仍失敗。",
    [
      `- run：${run.url}`,
      `- branch：\`${run.branch}\``,
      `- commit：\`${run.commit}\``,
      ...tests.map((test) => `- ${where(test)}`),
      `- 截圖：${run.screenshots ?? "這次沒有上傳截圖"}`,
    ].join("\n"),
    codeBlock(tests.flatMap((test) => test.errors.map(cut)).join("\n\n")),
  ].join("\n\n") + "\n";

/**
 * The issue title: the test's full name, its file path from the repo root
 * included, so tests of the same name in different files get different titles.
 */
const title = (fullName: string): string => `測試：${fullName} 偶爾失敗`;

const ISSUE_FOOTER =
  "CI 每遇到一次就在這裡留言記一筆（run 連結、branch、瀏覽器、錯誤訊息與截圖）。處理方式見 `docs/agents/testing.md` 的「測試偶爾失敗」。";

const newIssue = (fullName: string, tests: readonly RetriedTest[], run: RunInfo): Action => ({
  _tag: "OpenIssue",
  title: title(fullName),
  body:
    [
      testMarker(fullName),
      `CI 在 ${run.url} 發現這個測試不穩：第一次失敗，重試後才通過。`,
      `測試：\`${fullName}\``,
      ISSUE_FOOTER,
    ].join("\n\n") + "\n",
  labels: ["needs-triage", "flaky"],
  comment: record("flaky", tests, run),
});

/**
 * A test someone saw fail locally, that passed when run again alone.
 *
 * - `note`: why it seems unrelated to their change, and any clue they saw.
 * - `changed`: the files their branch changes, to judge that by.
 * - `finishedAt`, `load`: when the failing run ended, and the load then.
 */
export type Observation = {
  readonly test: RetriedTest;
  readonly note: string;
  readonly branch: string;
  readonly commit: string;
  readonly changed: readonly string[];
  readonly finishedAt: string;
  readonly load: number | null;
};

/** How many changed files an observation lists. */
const MAX_CHANGED = 20;

const observationText = (seen: Observation): string =>
  [
    LOCAL_MARKER,
    "本機遇到一次：`pnpm check` 失敗，單獨重跑後通過。這是開發途中的觀察，沒有深入排查，也不算進門檻。",
    `> ${seen.note.trim().replaceAll("\n", "\n> ")}`,
    [
      `- 時間：${seen.finishedAt}`,
      `- branch：\`${seen.branch}\``,
      `- commit：\`${seen.commit}\``,
      `- ${where(seen.test)}`,
      `- load average：${seen.load?.toFixed(1) ?? "沒有紀錄"}`,
      `- 當時改動的檔案：${
        seen.changed.length === 0
          ? "沒有"
          : seen.changed
              .slice(0, MAX_CHANGED)
              .map((file) => `\`${file}\``)
              .join("、") +
            (seen.changed.length > MAX_CHANGED ? ` 等 ${seen.changed.length} 個` : "")
      }`,
    ].join("\n"),
    codeBlock(seen.test.errors.map(cut).join("\n\n")),
  ].join("\n\n") + "\n";

/**
 * Where a local observation goes: a comment on the test's issue, or a new
 * issue when it has none. A closed issue stays closed and no label changes;
 * only CI's records do that.
 */
export const decideObservation = (
  seen: Observation,
  issues: readonly FlakyIssue[],
): Extract<Action, { _tag: "Comment" | "OpenIssue" }> => {
  const { fullName } = seen.test;
  const tracked = issueFor(fullName, issues);
  if (tracked !== undefined)
    return { _tag: "Comment", issue: tracked.number, body: observationText(seen) };
  return {
    _tag: "OpenIssue",
    title: title(fullName),
    body:
      [
        testMarker(fullName),
        "有人在本機發現這個測試不穩：`pnpm check` 失敗，單獨重跑後通過。",
        `測試：\`${fullName}\``,
        ISSUE_FOOTER,
      ].join("\n\n") + "\n",
    labels: ["needs-triage", "flaky"],
    comment: observationText(seen),
  };
};

/** The tests grouped by full name, in the order they first appear. */
const byName = (tests: readonly RetriedTest[]): Map<string, RetriedTest[]> => {
  const groups = new Map<string, RetriedTest[]>();
  for (const test of tests) groups.set(test.fullName, [...(groups.get(test.fullName) ?? []), test]);
  return groups;
};

/** The issue that tracks a test: an open one first, then the oldest. */
export const issueFor = (fullName: string, issues: readonly FlakyIssue[]): FlakyIssue | undefined =>
  issues
    .filter((issue) => markedTests(issue.body).includes(fullName))
    .toSorted((a, b) =>
      a.state === b.state ? a.number - b.number : a.state === "open" ? -1 : 1,
    )[0];

const recordFlaky = (
  fullName: string,
  tests: readonly RetriedTest[],
  run: RunInfo,
  issues: readonly FlakyIssue[],
): Action[] => {
  const tracked = issueFor(fullName, issues);
  if (tracked === undefined) return [newIssue(fullName, tests, run)];
  const comment: Action = {
    _tag: "Comment",
    issue: tracked.number,
    body: record("flaky", tests, run),
  };
  return tracked.state === "closed"
    ? [{ _tag: "Reopen", issue: tracked.number }, comment]
    : [comment];
};

/** How many CI records within {@link RECORD_WINDOW_MS} queue an issue for an agent. */
const RECORD_THRESHOLD = 3;
const RECORD_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Swaps `needs-triage` for `ready-for-agent` on each issue this run records
 * on that reaches RECORD_THRESHOLD CI records in RECORD_WINDOW_MS, this run's
 * included. Both kinds of record count: a test that failed after its retry is
 * as much a sign the issue is common as one that passed on it. Only an issue
 * still waiting for triage moves, so a label a person chose stays; and only
 * one open after this run, so a closed issue that got a failed record is not
 * queued.
 *
 * An issue this run reopens was fixed once and starts over: only records
 * since it was closed count, and one still queued for an agent goes back to
 * `needs-triage` until it is common again, so a single recurrence does not
 * take the weekly agent's turn on the strength of its old records.
 */
const relabels = (
  actions: readonly Action[],
  issues: readonly FlakyIssue[],
  now: Date,
): Action[] => {
  const recordedNow = new Map<number, number>();
  for (const action of actions)
    if (action._tag === "Comment" && recordKind(action.body) !== undefined)
      recordedNow.set(action.issue, (recordedNow.get(action.issue) ?? 0) + 1);
  return Array.from(recordedNow).flatMap(([number, count]): Action[] => {
    const tracked = issues.find((issue) => issue.number === number);
    if (tracked === undefined) return [];
    const reopened = actions.some((action) => action._tag === "Reopen" && action.issue === number);
    if (tracked.state === "closed" && !reopened) return [];
    const queued = tracked.labels.includes("ready-for-agent");
    const triaging = tracked.labels.includes("needs-triage");
    const requeue = reopened && queued;
    if (!requeue && (!triaging || queued)) return [];
    const windowStart = now.getTime() - RECORD_WINDOW_MS;
    const since =
      reopened && tracked.closedAt !== null
        ? Math.max(windowStart, tracked.closedAt.getTime())
        : windowStart;
    const earlier = tracked.comments.filter(
      (comment) => recordKind(comment.body) !== undefined && comment.createdAt.getTime() >= since,
    ).length;
    if (earlier + count >= RECORD_THRESHOLD)
      return requeue && !triaging
        ? []
        : [{ _tag: "Relabel", issue: number, add: ["ready-for-agent"], remove: ["needs-triage"] }];
    return requeue
      ? [{ _tag: "Relabel", issue: number, add: ["needs-triage"], remove: ["ready-for-agent"] }]
      : [];
  });
};

/**
 * A test that failed after its retry is left to the failing job, unless it
 * has a flaky issue: then CI records the failure there too, and the summary
 * names the issue, so whoever reads the failure learns the test is known to
 * be flaky without searching. Its issue stays as it is, closed or open: the
 * failure may be a real breakage rather than the old flakiness.
 */
const recordFailed = (
  tests: readonly RetriedTest[],
  run: RunInfo,
  issues: readonly FlakyIssue[],
): { actions: Action[]; known: { test: RetriedTest; issue: number }[] } => {
  const actions: Action[] = [];
  const known: { test: RetriedTest; issue: number }[] = [];
  for (const [fullName, group] of byName(tests)) {
    const tracked = issueFor(fullName, issues);
    if (tracked === undefined) continue;
    actions.push({ _tag: "Comment", issue: tracked.number, body: record("failed", group, run) });
    known.push(...group.map((test) => ({ test, issue: tracked.number })));
  }
  return { actions, known };
};

const failedSection = ({ test, issue }: { test: RetriedTest; issue: number }): string =>
  [`### \`${test.fullName}\``, where(test), `這個測試有已知的不穩紀錄：#${issue}`].join("\n\n");

export const decide = ({ tests, run, issues }: DecideInput): Decision => {
  const flaky = tests.filter((test) => test.outcome === "flaky");
  const failed = recordFailed(
    tests.filter((test) => test.outcome === "failed"),
    run,
    issues,
  );
  const actions = [
    ...Array.from(byName(flaky), ([fullName, group]) =>
      recordFlaky(fullName, group, run, issues),
    ).flat(),
    ...failed.actions,
  ];
  const sections = [
    ...(flaky.length === 0
      ? []
      : [
          "## 不穩的測試",
          `這次 run 有 ${flaky.length} 個測試第一次失敗，重試後才通過。`,
          ...flaky.map(flakySection),
        ]),
    ...(failed.known.length === 0
      ? []
      : [
          "## 重試後仍失敗的不穩測試",
          `這次 run 有 ${failed.known.length} 個測試重試後仍失敗，而且有已知的不穩紀錄。失敗可能是這個測試又不穩了，也可能是真的壞了，先看 issue 裡以前的紀錄。`,
          ...failed.known.map(failedSection),
        ]),
  ];
  return {
    actions: [...actions, ...relabels(actions, issues, run.now)],
    summary: sections.length === 0 ? "" : `${sections.join("\n\n")}\n`,
  };
};
