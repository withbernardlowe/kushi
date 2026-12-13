import { describe, expect, test } from "vitest";
import { childPath, type VaultEntry } from "../vault/index.ts";
import { createLinkSearch, linkTextOf, vaultFilesOf } from "./index.ts";

/** A tree holding a file at each of `paths`, with the folders above them. */
const treeOf = (paths: readonly string[], parent?: string): VaultEntry[] => {
  const prefix = parent === undefined ? "" : `${parent}/`;
  const files = paths.filter((path) => !path.includes("/"));
  const folders = [
    ...new Set(paths.filter((path) => path.includes("/")).map((path) => path.split("/")[0] ?? "")),
  ];
  return [
    ...files.map((name): VaultEntry => ({
      kind: "file",
      name,
      path: childPath(undefined, prefix + name),
    })),
    ...folders.map((name): VaultEntry => ({
      kind: "folder",
      name,
      path: childPath(undefined, prefix + name),
      children: treeOf(
        paths
          .filter((path) => path.startsWith(`${name}/`))
          .map((path) => path.slice(name.length + 1)),
        prefix + name,
      ),
    })),
  ];
};

const search = (paths: readonly string[], query: string): string[] =>
  createLinkSearch(vaultFilesOf(treeOf(paths)))
    .search(query)
    .map((suggestion) => suggestion.target.path);

describe("link suggestions", () => {
  test("a Chinese name is found by any piece of it", () => {
    expect(search(["中文輸入法的精妙奧義.md", "散步.md"], "精妙")).toEqual([
      "中文輸入法的精妙奧義.md",
    ]);
  });

  test("English names match whatever the case", () => {
    expect(search(["Kushi 設計.md", "其他.md"], "kushi")).toEqual(["Kushi 設計.md"]);
    expect(search(["kushi.md"], "KUSHI")).toEqual(["kushi.md"]);
  });

  test("files in folders are found by their name", () => {
    expect(search(["日記/2026-12-10.md", "想法.md"], "12-10")).toEqual(["日記/2026-12-10.md"]);
  });

  test("an empty query lists the first ten names in natural order", () => {
    const paths = Array.from({ length: 12 }, (_, index) => `${12 - index}.md`);
    expect(search(paths, "")).toEqual([
      "1.md",
      "2.md",
      "3.md",
      "4.md",
      "5.md",
      "6.md",
      "7.md",
      "8.md",
      "9.md",
      "10.md",
    ]);
  });

  test("never more than ten suggestions", () => {
    const paths = Array.from({ length: 30 }, (_, index) => `筆記${index}.md`);
    expect(search(paths, "筆記")).toHaveLength(10);
  });

  test("nothing matches: no suggestions", () => {
    expect(search(["散步.md"], "飛行")).toEqual([]);
  });

  test("a note's name is matched without .md; other files keep their extension", () => {
    expect(search(["想法.md"], "md")).toEqual([]);
    expect(search(["aaa.jpeg"], "jpeg")).toEqual(["aaa.jpeg"]);
  });

  test("each suggestion is shown by its name: a note without .md, other files whole", () => {
    const shown = createLinkSearch(vaultFilesOf(treeOf(["想法.md", "aaa.jpeg"])))
      .search("")
      .map((suggestion) => suggestion.name.text);
    expect(shown.toSorted()).toEqual(["aaa.jpeg", "想法"].toSorted());
  });

  test("dot files and what is in dot folders never show", () => {
    expect(search([".obsidian/app.json", ".DS_Store", "a/.hidden.md", "a/b.md"], "")).toEqual([
      "a/b.md",
    ]);
  });
});

describe("link text", () => {
  test("a note is written without .md", () => {
    const files = vaultFilesOf(treeOf(["日記/想法.md"]));
    expect(linkTextOf(files, childPath(undefined, "日記/想法.md"))).toBe("想法");
  });

  test("other files keep their extension", () => {
    const files = vaultFilesOf(treeOf(["附件/aaa.jpeg"]));
    expect(linkTextOf(files, childPath(undefined, "附件/aaa.jpeg"))).toBe("aaa.jpeg");
  });
});
