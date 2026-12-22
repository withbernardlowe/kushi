import { describe, expect, test } from "vitest";
import {
  type Action,
  decide,
  decideObservation,
  type FlakyIssue,
  markedTests,
  recordKind,
  recordMarker,
  type Observation,
  type RunInfo,
  testMarker,
} from "./decide.ts";
import type { RetriedTest } from "./results.ts";

const run: RunInfo = {
  url: "https://github.com/yurenju/kushi/actions/runs/42",
  branch: "claude/issue-1",
  commit: "0123456789abcdef",
  screenshots: "https://github.com/yurenju/kushi/actions/runs/42/artifacts/7",
  now: new Date("2026-12-21T10:00:00Z"),
};

const flaky = (overrides: Partial<RetriedTest> = {}): RetriedTest => ({
  outcome: "flaky",
  fullName: "apps/web/src/adapters/local/local-copy.test.ts > offline > renames a note",
  project: "browser (chromium)",
  browser: "chromium",
  errors: ["AssertionError: expected 'a.md' to be 'b.md'"],
  ...overrides,
});

describe("what CI does about the tests that needed a retry", () => {
  test("nothing at all when no test needed a retry", () => {
    expect(decide({ tests: [], run, issues: [] })).toEqual({ actions: [], summary: "" });
  });

  test("the summary lists each flaky test with its browser and error message", () => {
    const { summary } = decide({
      tests: [
        flaky(),
        flaky({
          fullName: "apps/web/src/app/sign-in.test.tsx > sign-in > redirects after signing in",
          project: "browser (firefox)",
          browser: "firefox",
          errors: ["AssertionError: expected 0 to be 1", "Error: second try timed out"],
        }),
      ],
      run,
      issues: [],
    });
    expect(summary).toBe(
      [
        "## 不穩的測試",
        "",
        "這次 run 有 2 個測試第一次失敗，重試後才通過。",
        "",
        "### `apps/web/src/adapters/local/local-copy.test.ts > offline > renames a note`",
        "",
        "瀏覽器：chromium",
        "",
        "```text",
        "AssertionError: expected 'a.md' to be 'b.md'",
        "```",
        "",
        "### `apps/web/src/app/sign-in.test.tsx > sign-in > redirects after signing in`",
        "",
        "瀏覽器：firefox",
        "",
        "```text",
        "AssertionError: expected 0 to be 1",
        "",
        "Error: second try timed out",
        "```",
        "",
      ].join("\n"),
    );
  });

  test("a test outside the browsers shows its project instead", () => {
    const { summary } = decide({
      tests: [flaky({ fullName: "scripts/a.test.ts > b", project: "node", browser: null })],
      run,
      issues: [],
    });
    expect(summary).toContain("### `scripts/a.test.ts > b`\n\nproject：node\n");
  });

  test("an error message that holds a code fence stays inside its own block", () => {
    const { summary } = decide({
      tests: [flaky({ errors: ["expected:\n```\nfoo\n```"] })],
      run,
      issues: [],
    });
    expect(summary).toContain("````text\nexpected:\n```\nfoo\n```\n````");
  });

  test("a very long error message is cut in the summary", () => {
    const message = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n");
    const { summary } = decide({ tests: [flaky({ errors: [message] })], run, issues: [] });
    expect(summary).toContain("line 39\n… 60 more lines\n```");
    expect(summary).not.toContain("line 40\n");
  });

  test("a test that failed after its retry is left to the failing job", () => {
    const failed = flaky({ outcome: "failed" });
    expect(decide({ tests: [failed], run, issues: [] })).toEqual({ actions: [], summary: "" });
  });
});

const localCopy = "apps/web/src/adapters/local/local-copy.test.ts > offline > renames a note";

const issue = (overrides: Partial<FlakyIssue> = {}): FlakyIssue => ({
  number: 254,
  state: "open",
  body: `<!-- kushi-flaky-test: ${localCopy} -->\n\nlocal-copy fails now and then.`,
  labels: ["flaky", "needs-triage"],
  closedAt: null,
  comments: [],
  ...overrides,
});

/** Each action in a line, without the text it posts. */
const steps = (actions: readonly Action[]): string[] =>
  actions.map((action) =>
    action._tag === "OpenIssue"
      ? `open "${action.title}" labelled ${action.labels.join(", ")}`
      : `${action._tag.toLowerCase()} #${action.issue}`,
  );

/** The text the actions post: comments, and a new issue's body and first comment. */
const posted = (actions: readonly Action[]): string =>
  actions
    .flatMap((action) =>
      action._tag === "Comment"
        ? [action.body]
        : action._tag === "OpenIssue"
          ? [action.body, action.comment]
          : [],
    )
    .join("\n");

describe("recording each flaky test on its issue", () => {
  test("a flaky test with no issue opens one, labelled for triage, its first record in a comment", () => {
    const { actions } = decide({ tests: [flaky()], run, issues: [] });
    expect(steps(actions)).toEqual([
      'open "測試：apps/web/src/adapters/local/local-copy.test.ts > offline > renames a note 偶爾失敗" labelled needs-triage, flaky',
    ]);
    const [opened] = actions;
    expect(opened?._tag === "OpenIssue" && opened.body).toContain(
      `<!-- kushi-flaky-test: ${localCopy} -->`,
    );
    expect(opened?._tag === "OpenIssue" && opened.body).toContain(run.url);
    expect(opened?._tag === "OpenIssue" && opened.comment).toMatch(
      /^<!-- kushi-flaky-record: flaky -->\n/,
    );
  });

  test("the first record names the run, branch, commit, browser, screenshots and errors", () => {
    const [opened] = decide({ tests: [flaky()], run, issues: [] }).actions;
    expect(opened?._tag === "OpenIssue" && opened.comment).toBe(
      [
        "<!-- kushi-flaky-record: flaky -->",
        "",
        "CI 遇到一次：第一次失敗，重試後才通過。",
        "",
        "- run：https://github.com/yurenju/kushi/actions/runs/42",
        "- branch：`claude/issue-1`",
        "- commit：`0123456789abcdef`",
        "- 瀏覽器：chromium",
        "- 截圖：https://github.com/yurenju/kushi/actions/runs/42/artifacts/7",
        "",
        "```text",
        "AssertionError: expected 'a.md' to be 'b.md'",
        "```",
        "",
      ].join("\n"),
    );
  });

  test("a flaky test with an open issue only gets a comment there", () => {
    const { actions } = decide({ tests: [flaky()], run, issues: [issue()] });
    expect(steps(actions)).toEqual(["comment #254"]);
    expect(posted(actions)).toContain(`- run：${run.url}`);
  });

  test("a flaky test whose issue was closed reopens it and comments there", () => {
    const { actions } = decide({ tests: [flaky()], run, issues: [issue({ state: "closed" })] });
    expect(steps(actions)).toEqual(["reopen #254", "comment #254"]);
    expect(posted(actions)).toMatch(/^<!-- kushi-flaky-record: flaky -->\n/);
  });

  test("an open issue for the test wins over a closed duplicate", () => {
    const { actions } = decide({
      tests: [flaky()],
      run,
      issues: [issue({ number: 119, state: "closed" }), issue({ number: 300 })],
    });
    expect(steps(actions)).toEqual(["comment #300"]);
  });

  test("the same test flaky in Chromium and in Firefox is recorded on one issue, each naming its browser", () => {
    const chromium = decide({ tests: [flaky()], run, issues: [issue()] }).actions;
    const firefox = decide({
      tests: [flaky({ project: "browser (firefox)", browser: "firefox" })],
      run,
      issues: [issue()],
    }).actions;
    expect(steps(chromium)).toEqual(["comment #254"]);
    expect(posted(chromium)).toContain("- 瀏覽器：chromium");
    expect(steps(firefox)).toEqual(["comment #254"]);
    expect(posted(firefox)).toContain("- 瀏覽器：firefox");
  });

  test("tests with the same name in different files open issues with different titles", () => {
    const { actions } = decide({
      tests: [
        flaky({ fullName: "apps/web/src/a/index.test.ts > works" }),
        flaky({ fullName: "apps/web/src/b/index.test.ts > works" }),
      ],
      run,
      issues: [],
    });
    expect(steps(actions)).toEqual([
      'open "測試：apps/web/src/a/index.test.ts > works 偶爾失敗" labelled needs-triage, flaky',
      'open "測試：apps/web/src/b/index.test.ts > works 偶爾失敗" labelled needs-triage, flaky',
    ]);
  });

  test("each flaky test of a run is recorded on its own issue", () => {
    const signIn = "apps/web/src/app/sign-in.test.tsx > sign-in > redirects after signing in";
    const { actions } = decide({
      tests: [flaky(), flaky({ fullName: signIn }), flaky({ fullName: "scripts/a.test.ts > b" })],
      run,
      issues: [issue(), issue({ number: 174, body: `<!-- kushi-flaky-test: ${signIn} -->` })],
    });
    expect(steps(actions)).toEqual([
      "comment #254",
      "comment #174",
      'open "測試：scripts/a.test.ts > b 偶爾失敗" labelled needs-triage, flaky',
    ]);
  });

  test("an issue that marks several tests with one cause tracks each of them", () => {
    const other = "apps/web/src/app/local-copy.test.tsx > offline > moves a folder";
    const { actions } = decide({
      tests: [flaky({ fullName: other })],
      run,
      issues: [issue({ body: `${testMarker(localCopy)}\n${testMarker(other)}\n\nSame cause.` })],
    });
    expect(steps(actions)).toEqual(["comment #254"]);
  });

  test("an issue that marks another test, or none, is not the test's issue", () => {
    const { actions } = decide({
      tests: [flaky()],
      run,
      issues: [
        issue({ number: 1, body: `<!-- kushi-flaky-test: ${localCopy} > more -->` }),
        issue({ number: 2, body: localCopy }),
      ],
    });
    expect(steps(actions)).toEqual([
      'open "測試：apps/web/src/adapters/local/local-copy.test.ts > offline > renames a note 偶爾失敗" labelled needs-triage, flaky',
    ]);
  });
});

describe("pointing out a known flaky issue when a test failed after its retry", () => {
  const failed = (overrides: Partial<RetriedTest> = {}): RetriedTest =>
    flaky({ outcome: "failed", ...overrides });

  test("a failed test with an issue gets a failed record there, and the summary names the issue", () => {
    const { actions, summary } = decide({ tests: [failed()], run, issues: [issue()] });
    expect(steps(actions)).toEqual(["comment #254"]);
    expect(posted(actions)).toBe(
      [
        "<!-- kushi-flaky-record: failed -->",
        "",
        "CI 遇到一次：重試後仍失敗。",
        "",
        "- run：https://github.com/yurenju/kushi/actions/runs/42",
        "- branch：`claude/issue-1`",
        "- commit：`0123456789abcdef`",
        "- 瀏覽器：chromium",
        "- 截圖：https://github.com/yurenju/kushi/actions/runs/42/artifacts/7",
        "",
        "```text",
        "AssertionError: expected 'a.md' to be 'b.md'",
        "```",
        "",
      ].join("\n"),
    );
    expect(summary).toBe(
      [
        "## 重試後仍失敗的不穩測試",
        "",
        "這次 run 有 1 個測試重試後仍失敗，而且有已知的不穩紀錄。失敗可能是這個測試又不穩了，也可能是真的壞了，先看 issue 裡以前的紀錄。",
        "",
        "### `apps/web/src/adapters/local/local-copy.test.ts > offline > renames a note`",
        "",
        "瀏覽器：chromium",
        "",
        "這個測試有已知的不穩紀錄：#254",
        "",
      ].join("\n"),
    );
  });

  test("a failed record reads differently from a flaky one", () => {
    const flakyRecord = posted(decide({ tests: [flaky()], run, issues: [issue()] }).actions);
    const failedRecord = posted(decide({ tests: [failed()], run, issues: [issue()] }).actions);
    expect(recordKind(flakyRecord)).toBe("flaky");
    expect(recordKind(failedRecord)).toBe("failed");
    expect(flakyRecord).toContain("重試後才通過");
    expect(failedRecord).toContain("重試後仍失敗");
  });

  test("a failed test whose issue was closed gets the record there without reopening it", () => {
    const { actions, summary } = decide({
      tests: [failed()],
      run,
      issues: [issue({ number: 119, state: "closed" })],
    });
    expect(steps(actions)).toEqual(["comment #119"]);
    expect(summary).toContain("這個測試有已知的不穩紀錄：#119");
  });

  test("a failed test with no issue gets nothing, next to a flaky one that is recorded", () => {
    const signIn = "apps/web/src/app/sign-in.test.tsx > sign-in > redirects after signing in";
    const { actions, summary } = decide({
      tests: [flaky({ fullName: signIn }), failed()],
      run,
      issues: [issue({ number: 174, body: testMarker(signIn) })],
    });
    expect(steps(actions)).toEqual(["comment #174"]);
    expect(summary).toContain("## 不穩的測試");
    expect(summary).not.toContain("重試後仍失敗");
  });

  test("the flaky tests and the known failed ones each get their own section", () => {
    const signIn = "apps/web/src/app/sign-in.test.tsx > sign-in > redirects after signing in";
    const { actions, summary } = decide({
      tests: [failed(), flaky({ fullName: signIn })],
      run,
      issues: [issue(), issue({ number: 174, body: testMarker(signIn) })],
    });
    expect(steps(actions)).toEqual(["comment #174", "comment #254"]);
    expect(summary).toMatch(/^## 不穩的測試\n[\s\S]*\n## 重試後仍失敗的不穩測試\n[\s\S]*#254\n$/);
  });
});

describe("the markers CI reads back from GitHub", () => {
  test("an issue body names the tests its markers hold, wherever they sit", () => {
    const other = "scripts/a.test.ts > b";
    expect(markedTests(`Seen twice.\n\n${testMarker(localCopy)}\n${testMarker(other)}\n`)).toEqual([
      localCopy,
      other,
    ]);
    expect(markedTests("Seen twice.")).toEqual([]);
  });

  test("only a comment that opens with a record marker is a CI record", () => {
    expect(recordKind(`${recordMarker("flaky")}\n\nCI 遇到一次`)).toBe("flaky");
    expect(recordKind(`${recordMarker("failed")}\n\nCI 遇到一次`)).toBe("failed");
    expect(recordKind(`I think this is it:\n> ${recordMarker("flaky")}`)).toBeUndefined();
  });
});

/** A comment on an issue, written the given number of days before the run. */
const commentAt = (daysAgo: number, body: string) => ({
  body,
  createdAt: new Date(run.now.getTime() - daysAgo * 24 * 60 * 60 * 1000),
});

const ciRecord = (daysAgo: number) => commentAt(daysAgo, `${recordMarker("flaky")}\n\nCI 遇到一次`);

describe("queueing an issue for an agent once it is common", () => {
  test("the third record in 14 days swaps needs-triage for ready-for-agent", () => {
    const { actions } = decide({
      tests: [flaky()],
      run,
      issues: [issue({ comments: [ciRecord(10), ciRecord(1)] })],
    });
    expect(steps(actions)).toEqual(["comment #254", "relabel #254"]);
    expect(actions[1]).toEqual({
      _tag: "Relabel",
      issue: 254,
      add: ["ready-for-agent"],
      remove: ["needs-triage"],
    });
  });

  test("the second record leaves the labels alone", () => {
    const { actions } = decide({
      tests: [flaky()],
      run,
      issues: [issue({ comments: [ciRecord(3)] })],
    });
    expect(steps(actions)).toEqual(["comment #254"]);
  });

  test("records older than 14 days do not count", () => {
    const { actions } = decide({
      tests: [flaky()],
      run,
      issues: [issue({ comments: [ciRecord(15), ciRecord(30), ciRecord(13)] })],
    });
    expect(steps(actions)).toEqual(["comment #254"]);
  });

  test("comments people write do not count", () => {
    const { actions } = decide({
      tests: [flaky()],
      run,
      issues: [
        issue({
          comments: [
            commentAt(2, "Seen it again on my branch."),
            commentAt(1, `Quoting CI:\n> ${recordMarker("flaky")}`),
            ciRecord(1),
          ],
        }),
      ],
    });
    expect(steps(actions)).toEqual(["comment #254"]);
  });

  test("records of a test that failed after its retry count too", () => {
    const failedRecord = commentAt(4, `${recordMarker("failed")}\n\nCI 遇到一次`);
    const { actions } = decide({
      tests: [flaky()],
      run,
      issues: [issue({ comments: [failedRecord, ciRecord(1)] })],
    });
    expect(steps(actions)).toEqual(["comment #254", "relabel #254"]);
  });

  test("a run whose only record is a failed one can reach the threshold", () => {
    const { actions } = decide({
      tests: [flaky({ outcome: "failed" })],
      run,
      issues: [issue({ comments: [ciRecord(10), ciRecord(1)] })],
    });
    expect(steps(actions)).toEqual(["comment #254", "relabel #254"]);
  });

  test("an issue already ready for an agent is not relabelled again", () => {
    const { actions } = decide({
      tests: [flaky()],
      run,
      issues: [
        issue({ labels: ["flaky", "ready-for-agent"], comments: [ciRecord(5), ciRecord(1)] }),
      ],
    });
    expect(steps(actions)).toEqual(["comment #254"]);
  });

  test("an issue a person triaged some other way keeps its label", () => {
    const { actions } = decide({
      tests: [flaky()],
      run,
      issues: [
        issue({ labels: ["flaky", "ready-for-human"], comments: [ciRecord(5), ciRecord(1)] }),
      ],
    });
    expect(steps(actions)).toEqual(["comment #254"]);
  });

  test("a closed issue that only gets a failed record is not queued, as it stays closed", () => {
    const { actions } = decide({
      tests: [flaky({ outcome: "failed" })],
      run,
      issues: [issue({ state: "closed", comments: [ciRecord(6), ciRecord(2)] })],
    });
    expect(steps(actions)).toEqual(["comment #254"]);
  });

  test("a reopened issue that reaches the threshold is queued after its comment", () => {
    const { actions } = decide({
      tests: [flaky()],
      run,
      issues: [issue({ state: "closed", comments: [ciRecord(6), ciRecord(2)] })],
    });
    expect(steps(actions)).toEqual(["reopen #254", "comment #254", "relabel #254"]);
  });

  test("a fixed issue that comes back goes back to triage", () => {
    const { actions } = decide({
      tests: [flaky()],
      run,
      issues: [
        issue({
          state: "closed",
          labels: ["flaky", "ready-for-agent"],
          closedAt: commentAt(5, "").createdAt,
          comments: [ciRecord(10), ciRecord(8), ciRecord(7)],
        }),
      ],
    });
    expect(steps(actions)).toEqual(["reopen #254", "comment #254", "relabel #254"]);
    expect(actions[2]).toEqual({
      _tag: "Relabel",
      issue: 254,
      add: ["needs-triage"],
      remove: ["ready-for-agent"],
    });
  });

  test("a fixed issue that is common again since it was closed stays queued", () => {
    const { actions } = decide({
      tests: [flaky()],
      run,
      issues: [
        issue({
          state: "closed",
          labels: ["flaky", "ready-for-agent"],
          closedAt: commentAt(5, "").createdAt,
          comments: [ciRecord(8), ciRecord(4), ciRecord(2)],
        }),
      ],
    });
    expect(steps(actions)).toEqual(["reopen #254", "comment #254"]);
  });

  test("records from before an issue was closed do not queue it again", () => {
    const { actions } = decide({
      tests: [flaky()],
      run,
      issues: [
        issue({
          state: "closed",
          closedAt: commentAt(5, "").createdAt,
          comments: [ciRecord(8), ciRecord(7)],
        }),
      ],
    });
    expect(steps(actions)).toEqual(["reopen #254", "comment #254"]);
  });

  test("a closed issue a person triaged some other way keeps its label when it comes back", () => {
    const { actions } = decide({
      tests: [flaky()],
      run,
      issues: [
        issue({
          state: "closed",
          labels: ["flaky", "ready-for-human"],
        }),
      ],
    });
    expect(steps(actions)).toEqual(["reopen #254", "comment #254"]);
  });
});

describe("a failure seen locally", () => {
  const seen: Observation = {
    test: flaky({ outcome: "failed" }),
    note: "只改了游標，和匯入無關。\n像是請求晚到。",
    branch: "claude/caret",
    commit: "0123456789abcdef",
    changed: ["apps/web/src/editor/view/caret.ts"],
    finishedAt: "2026-12-22T05:00:00.000Z",
    load: 4.25,
  };
  const tracking = (state: "open" | "closed"): FlakyIssue => ({
    number: 7,
    state,
    body: testMarker(seen.test.fullName),
    labels: ["needs-triage", "flaky"],
    closedAt: null,
    comments: [],
  });

  test("becomes a comment on the test's issue, open or closed, with what the next agent needs", () => {
    for (const state of ["open", "closed"] as const) {
      const action = decideObservation(seen, [tracking(state)]);
      const body = action._tag === "Comment" && action.issue === 7 ? action.body : "";
      expect(body).toContain("> 只改了游標，和匯入無關。\n> 像是請求晚到。");
      expect(body).toContain("- commit：`0123456789abcdef`");
      expect(body).toContain("- 瀏覽器：chromium");
      expect(body).toContain("`apps/web/src/editor/view/caret.ts`");
      expect(body).toContain("AssertionError: expected 'a.md' to be 'b.md'");
    }
  });

  test("opens an issue CI will find when the test has none", () => {
    const action = decideObservation(seen, []);
    expect(action).toMatchObject({ _tag: "OpenIssue", labels: ["needs-triage", "flaky"] });
    expect(action._tag === "OpenIssue" && markedTests(action.body)).toEqual([seen.test.fullName]);
  });

  test("is not a CI record, so it never counts towards the threshold", () => {
    const action = decideObservation(seen, [tracking("open")]);
    const body = action._tag === "Comment" ? action.body : "";
    expect(recordKind(body)).toBeUndefined();
    const comments = [body, body, body].map((text) => ({ body: text, createdAt: run.now }));
    const { actions } = decide({
      tests: [flaky()],
      run,
      issues: [{ ...tracking("open"), comments }],
    });
    expect(actions.map(({ _tag }) => _tag)).toEqual(["Comment"]);
  });
});
