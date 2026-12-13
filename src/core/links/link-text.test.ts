import { describe, expect, test } from "vitest";
import { childPath, type VaultEntry } from "../vault/index.ts";
import { linkTextOf, vaultFilesOf } from "./index.ts";

/** A tree holding a file at each of `paths`, with the folders above them. */
const treeOf = (paths: readonly string[], parent = ""): VaultEntry[] => {
  const files = paths.filter((path) => !path.includes("/"));
  const folders = [...new Set(paths.flatMap((path) => path.split("/").slice(0, -1).slice(0, 1)))];
  return [
    ...files.map((name): VaultEntry => ({
      kind: "file",
      name,
      path: childPath(undefined, parent + name),
    })),
    ...folders.map((name): VaultEntry => ({
      kind: "folder",
      name,
      path: childPath(undefined, parent + name),
      children: treeOf(
        paths
          .filter((path) => path.startsWith(`${name}/`))
          .map((path) => path.slice(name.length + 1)),
        `${parent + name}/`,
      ),
    })),
  ];
};

/** The link text of each of `paths` in a vault holding `paths` and `others`. */
const linkTexts = (paths: readonly string[], others: readonly string[] = []): string[] => {
  const files = vaultFilesOf(treeOf([...paths, ...others]));
  return paths.map((path) => linkTextOf(files, childPath(undefined, path)));
};

// Obsidian's default "shortest path when possible": the name alone when no
// other file has it, otherwise the whole path from the vault's root
// (`MetadataCache.fileToLinktext` in obsidian.d.ts).
describe("link text", () => {
  test("a name no other file has is written alone", () => {
    expect(linkTexts(["日記/想法.md"], ["日記/散步.md", "想法.jpeg"])).toEqual(["想法"]);
  });

  test("a name two notes share is written with the note's whole path", () => {
    expect(linkTexts(["日記/想法.md", "工作/想法.md"])).toEqual(["日記/想法", "工作/想法"]);
  });

  test("three or more files sharing a name are each written with their whole path", () => {
    expect(linkTexts(["想法.md", "日記/想法.md", "日記/2026/想法.md"])).toEqual([
      "想法",
      "日記/想法",
      "日記/2026/想法",
    ]);
  });

  test("other files keep their extension, with their path when the name is shared", () => {
    expect(linkTexts(["aaa.jpeg", "附件/aaa.jpeg", "附件/bbb.png"])).toEqual([
      "aaa.jpeg",
      "附件/aaa.jpeg",
      "bbb.png",
    ]);
  });

  test("names differing only in case are the same name", () => {
    expect(linkTexts(["Kushi.md", "專案/kushi.md"])).toEqual(["Kushi", "專案/kushi"]);
  });
});
