import { describe, expect, test } from "vitest";
import {
  folderOf,
  foldersAbove,
  isNote,
  nameOf,
  parseNotePath,
  splitExtension,
  withoutNoteExtension,
} from "./index.ts";

describe("a note path from outside", () => {
  test.each(["日記/2026-12-10.md", "README.md", "a/b/c.canvas", "有 空白.md"])(
    "%s is a path in the vault",
    (raw) => {
      expect(parseNotePath(raw)).toEqual({ _tag: "Ok", value: raw });
    },
  );

  test.each(["", "/abs.md", "trailing/", "a//b.md", "./a.md", "a/../b.md", "..", "a\\b.md"])(
    "%j is not",
    (raw) => {
      expect(parseNotePath(raw)._tag).toBe("Err");
    },
  );
});

test("a path's name is its last segment", () => {
  const path = parseNotePath("日記/2026/12-10.md");
  expect(path._tag === "Ok" && nameOf(path.value)).toBe("12-10.md");
});

test("a path's folder is all but its last segment; at the vault's root it has none", () => {
  const nested = parseNotePath("日記/2026/12-10.md");
  expect(nested._tag === "Ok" && folderOf(nested.value)).toBe("日記/2026");
  const atRoot = parseNotePath("README.md");
  expect(atRoot._tag === "Ok" && folderOf(atRoot.value)).toBeUndefined();
});

test("only Markdown files are notes", () => {
  expect(isNote("日記/a.md")).toBe(true);
  expect(isNote("cover.png")).toBe(false);
  expect(isNote("board.canvas")).toBe(false);
  expect(isNote("notes.md.pdf")).toBe(false);
});

test("a note's name is said without .md; other names stay whole", () => {
  expect(withoutNoteExtension("散步.md")).toBe("散步");
  expect(withoutNoteExtension("散步（Kushi 衝突 12-10 09.05）.md")).toBe(
    "散步（Kushi 衝突 12-10 09.05）",
  );
  expect(withoutNoteExtension("cover.png")).toBe("cover.png");
});

test("a name splits into its stem and extension; a dot file or no extension stays whole", () => {
  expect(splitExtension("日記.md")).toEqual(["日記", ".md"]);
  expect(splitExtension("archive.tar.gz")).toEqual(["archive.tar", ".gz"]);
  expect(splitExtension(".obsidian")).toEqual([".obsidian", ""]);
  expect(splitExtension("README")).toEqual(["README", ""]);
});

test("the folders above a path come outermost first", () => {
  const path = parseNotePath("專案/Kushi/設計.md");
  expect(path._tag === "Ok" && foldersAbove(path.value)).toEqual(["專案", "專案/Kushi"]);
  const top = parseNotePath("README.md");
  expect(top._tag === "Ok" && foldersAbove(top.value)).toEqual([]);
});
