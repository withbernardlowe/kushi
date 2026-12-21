import { describe, expect, test } from "vitest";
import { decide, type RunInfo } from "./decide.ts";
import type { RetriedTest } from "./results.ts";

const run: RunInfo = {
  url: "https://github.com/yurenju/kushi/actions/runs/42",
  branch: "claude/issue-1",
  commit: "0123456789abcdef",
  browser: "chromium",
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
    const { actions, summary } = decide({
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
    expect(actions).toEqual([]);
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
