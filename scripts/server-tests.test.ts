import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { changedSinceMain, needsServerTests } from "./server-tests.ts";

describe("needsServerTests", () => {
  test.each([
    "apps/server/src/api/protocol.ts",
    "packages/core/src/sync/protocol.ts",
    "wrangler.jsonc",
    "vitest.config.ts",
    "scripts/test-projects.ts",
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
  ])("is true when %s changed", (path) => {
    expect(needsServerTests(["docs/overview.md", path])).toBe(true);
  });

  test("is false when only the app, the CLI, docs or other scripts changed", () => {
    const paths = [
      "apps/web/src/app/vault/note-list.tsx",
      "apps/web/package.json",
      "apps/cli/src/errors.ts",
      "docs/agents/testing.md",
      "scripts/check.ts",
    ];
    expect(needsServerTests(paths)).toBe(false);
    expect(needsServerTests([])).toBe(false);
  });

  test("is true when what changed is unknown", () => {
    expect(needsServerTests(undefined)).toBe(true);
  });
});

describe("changedSinceMain", () => {
  let dir = "";
  const git = (...args: readonly string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: dir,
      stdio: "pipe",
    });
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const commit = () => {
    git("add", "-A");
    git("commit", "-q", "-m", "change");
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kushi-server-tests-"));
    git("init", "-q");
    write("apps/server/moved.ts", "a file long enough for git to see its move as a rename\n");
    write("edited.ts", "before\n");
    write(".gitignore", "ignored.ts\n");
    commit();
    git("update-ref", "refs/remotes/origin/main", "HEAD");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("is empty when nothing changed", () => {
    expect(changedSinceMain(dir)).toEqual([]);
  });

  test("lists committed, uncommitted and untracked files, but no ignored ones", () => {
    write("committed.ts", "");
    commit();
    write("edited.ts", "after\n");
    write("新檔.ts", "");
    write("ignored.ts", "");
    expect(changedSinceMain(dir)?.toSorted()).toEqual(["committed.ts", "edited.ts", "新檔.ts"]);
  });

  test("lists a moved file under its old path too", () => {
    mkdirSync(join(dir, "apps/web"), { recursive: true });
    git("mv", "apps/server/moved.ts", "apps/web/moved.ts");
    commit();
    expect(changedSinceMain(dir)).toContain("apps/server/moved.ts");
  });

  test("is unknown when there is no origin/main to compare with", () => {
    git("update-ref", "-d", "refs/remotes/origin/main");
    expect(changedSinceMain(dir)).toBeUndefined();
  });
});
