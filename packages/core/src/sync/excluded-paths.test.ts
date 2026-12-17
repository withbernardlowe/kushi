import { describe, expect, test } from "vitest";
import { DEFAULT_IGNORE_TEXT, parseExcludedPaths } from "./excluded-paths.ts";

describe("the default rules of a new vault", () => {
  const rules = parseExcludedPaths(DEFAULT_IGNORE_TEXT);

  test.each([
    ["node_modules/left-pad/index.js", "file"],
    ["project/node_modules/x.js", "file"],
    [".git/HEAD", "file"],
    [".DS_Store", "file"],
    ["日記/.DS_Store", "file"],
    ["Thumbs.db", "file"],
    ["desktop.ini", "file"],
    [".obsidian/workspace.json", "file"],
    [".obsidian", "folder"],
    [".trash/old.md", "file"],
    ["notes/.cache/a.md", "file"],
    [".kushi/local/state.json", "file"],
    [".kushi/local", "folder"],
  ] as const)("excludes %s", (path, kind) => {
    expect(rules.isExcluded(path, kind)).toBe(true);
  });

  test.each([
    ["散步.md", "file"],
    ["日記/2026/散步.md", "file"],
    [".kushi/ignore", "file"],
    [".kushi", "folder"],
    [".gitignore", "file"],
    ["node_modules", "file"],
  ] as const)("keeps %s", (path, kind) => {
    expect(rules.isExcluded(path, kind)).toBe(false);
  });
});

describe("gitignore syntax", () => {
  test("a pattern with a slash in it is anchored at the vault's root", () => {
    const rules = parseExcludedPaths("drafts/old\n");
    expect(rules.isExcluded("drafts/old/a.md", "file")).toBe(true);
    expect(rules.isExcluded("x/drafts/old/a.md", "file")).toBe(false);
  });

  test("a leading slash anchors a name to the root", () => {
    const rules = parseExcludedPaths("/build\n");
    expect(rules.isExcluded("build/a.md", "file")).toBe(true);
    expect(rules.isExcluded("notes/build/a.md", "file")).toBe(false);
  });

  test("wildcards: *, ? and **", () => {
    const rules = parseExcludedPaths("*.tmp\nlog?.txt\narchive/**/secret.md\n");
    expect(rules.isExcluded("a/b/c.tmp", "file")).toBe(true);
    expect(rules.isExcluded("log1.txt", "file")).toBe(true);
    expect(rules.isExcluded("log12.txt", "file")).toBe(false);
    expect(rules.isExcluded("archive/secret.md", "file")).toBe(true);
    expect(rules.isExcluded("archive/2024/06/secret.md", "file")).toBe(true);
    expect(rules.isExcluded("other/secret.md", "file")).toBe(false);
  });

  test("a later ! rule takes a path back, comments and blank lines are skipped", () => {
    const rules = parseExcludedPaths("# attachments\n\n*.pdf\n!keep.pdf\n");
    expect(rules.isExcluded("a.pdf", "file")).toBe(true);
    expect(rules.isExcluded("keep.pdf", "file")).toBe(false);
  });

  test("the device's own sync state is always excluded, whatever the rules say", () => {
    const rules = parseExcludedPaths("!.kushi/local/\n");
    expect(rules.isExcluded(".kushi/local/state.json", "file")).toBe(true);
  });
});
