import { describe, expect, test } from "vitest";
import {
  lintFeedback,
  needsInstall,
  sessionStartDecision,
  shouldFormat,
  shouldLint,
  syncPlan,
  type StartPoint,
} from "./decisions.ts";

const PROJECT = "/repo";

describe("which edited files the PostToolUse hook touches", () => {
  test.each([
    ["/repo/src/core/vault.ts", true, true],
    ["/repo/src/app/App.tsx", true, true],
    ["/repo/docs/agents/errors.md", true, false],
    ["/repo/package.json", true, false],
    ["/repo/node_modules/x/index.ts", false, false],
    ["/elsewhere/notes.ts", false, false],
    ["/repo/LICENSE", false, false],
  ])("%s → format %s, lint %s", (file, format, lint) => {
    expect(shouldFormat(file, PROJECT)).toBe(format);
    expect(shouldLint(file, PROJECT)).toBe(lint);
  });
});

describe("PostToolUse lint feedback", () => {
  test("says nothing when lint passes", () => {
    expect(lintFeedback("src/a.ts", { passed: true, output: "" })).toBeUndefined();
  });

  test("blocks with the lint output so the agent fixes it now", () => {
    const output = "src/a.ts:1:1: error kushi(no-throw): ...";
    expect(lintFeedback("src/a.ts", { passed: false, output })).toEqual({
      decision: "block",
      reason: `Lint errors in src/a.ts. Fix them before moving on:\n${output}`,
    });
  });
});

describe("SessionStart hook brings a fresh worktree up to date", () => {
  const before = "aaa";
  const after = "bbb";
  const fresh: StartPoint = { head: before, clean: true, remoteBefore: before, remoteAfter: after };

  test("fast-forwards a clean worktree that still sits where the default branch was", () => {
    expect(syncPlan(fresh)).toEqual({ _tag: "FastForward", from: before, to: after });
  });

  test("stays when the fetch brought nothing new", () => {
    expect(syncPlan({ ...fresh, remoteAfter: before })).toEqual({ _tag: "Stay" });
  });

  test("stays when the branch started somewhere else or already has commits", () => {
    expect(syncPlan({ ...fresh, head: "ccc" })).toEqual({ _tag: "Stay" });
  });

  test("stays when the working tree has changes", () => {
    expect(syncPlan({ ...fresh, clean: false })).toEqual({ _tag: "Stay" });
  });

  test("stays when the default branch cannot be resolved, before or after the fetch", () => {
    expect(syncPlan({ ...fresh, remoteBefore: undefined })).toEqual({ _tag: "Stay" });
    expect(syncPlan({ ...fresh, remoteAfter: undefined })).toEqual({ _tag: "Stay" });
  });

  test.each([
    [["pnpm-lock.yaml"], true],
    [["package.json", "src/a.ts"], true],
    [["src/a.ts", "docs/x.md"], false],
    [["sub/package.json"], false],
    [[], false],
  ])("%j changed → reinstall %s", (files, install) => {
    expect(needsInstall(files)).toBe(install);
  });

  test("tells the user and the agent which commits the worktree moved between", () => {
    const output = sessionStartDecision({ from: "aaaaaaaaaa", to: "bbbbbbbbbb" });
    expect(output?.systemMessage).toMatch(/aaaaaaa.*bbbbbbb/);
    expect(output?.hookSpecificOutput?.additionalContext).toMatch(/origin\/main/);
  });

  test("stays quiet when the worktree was not moved", () => {
    expect(sessionStartDecision(undefined)).toBeUndefined();
  });
});
