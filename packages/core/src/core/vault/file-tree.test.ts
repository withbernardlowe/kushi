import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { childPath, entriesIn, foldersIn, type VaultEntry, visibleTree } from "./index.ts";

const file = (path: string): VaultEntry => ({
  kind: "file",
  name: path.split("/").at(-1) ?? path,
  path: childPath(undefined, path),
});
const folder = (path: string, children: readonly VaultEntry[]): VaultEntry => ({
  kind: "folder",
  name: path.split("/").at(-1) ?? path,
  path: childPath(undefined, path),
  children,
});

const names = (entries: readonly VaultEntry[]): string[] => entries.map((entry) => entry.name);

describe("the file tree as shown", () => {
  test("puts folders before files", () => {
    const tree = visibleTree([file("a.md"), folder("z", []), file("b.png"), folder("m", [])]);
    expect(names(tree)).toEqual(["m", "z", "a.md", "b.png"]);
  });

  test("orders numbers inside names by their value", () => {
    const tree = visibleTree([file("10.md"), file("2.md"), file("1.md"), file("2026-12-9.md")]);
    expect(names(tree)).toEqual(["1.md", "2.md", "10.md", "2026-12-9.md"]);
  });

  test("sorts the children of nested folders too", () => {
    const tree = visibleTree([
      folder("專案", [file("專案/b.md"), folder("專案/子", []), file("專案/a.md")]),
    ]);
    const project = tree[0];
    expect(project?.kind === "folder" && names(project.children)).toEqual(["子", "a.md", "b.md"]);
  });

  test("keeps folders that hold no notes", () => {
    expect(names(visibleTree([folder("空的", [])]))).toEqual(["空的"]);
  });
});

const nameArb = fc.oneof(
  fc.constantFrom("日記", "README.md", "2.md", "10.md"),
  fc
    .string({ minLength: 1, maxLength: 6 })
    .filter((name) => !/[/\\]/.test(name) && name !== "." && name !== ".."),
);

const treeArb: fc.Arbitrary<readonly VaultEntry[]> = fc.letrec<{
  entries: readonly VaultEntry[];
  entry: VaultEntry;
}>((tie) => ({
  entries: fc.array(tie("entry"), { maxLength: 5 }),
  entry: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    nameArb.map((name): VaultEntry => ({ kind: "file", name, path: childPath(undefined, name) })),
    fc
      .record({ name: nameArb, children: tie("entries") })
      .map(({ name, children }): VaultEntry => ({
        kind: "folder",
        name,
        path: childPath(undefined, name),
        children,
      })),
  ),
})).entries;

const everyLevel = (entries: readonly VaultEntry[]): (readonly VaultEntry[])[] => [
  entries,
  ...entries.flatMap((entry) => (entry.kind === "folder" ? everyLevel(entry.children) : [])),
];

describe("the file tree as shown, for any tree", () => {
  test("lists every folder before every file, at every level", () => {
    fc.assert(
      fc.property(treeArb, (tree) => {
        for (const level of everyLevel(visibleTree(tree))) {
          const firstFile = level.findIndex((entry) => entry.kind === "file");
          if (firstFile === -1) continue;
          expect(level.slice(firstFile).some((entry) => entry.kind === "folder")).toBe(false);
        }
      }),
    );
  });

  test("keeps every entry, at every level", () => {
    fc.assert(
      fc.property(treeArb, (tree) => {
        const count = (entries: readonly VaultEntry[]) => everyLevel(entries).flat().length;
        expect(count(visibleTree(tree))).toBe(count(tree));
      }),
    );
  });
});

describe("what is in a folder of the tree", () => {
  const tree = [
    folder("日記", [folder("日記/舊", [file("日記/舊/a.md")]), file("日記/b.md")]),
    file("c.md"),
  ];

  test("is the tree itself at the top", () => {
    expect(names(entriesIn(tree, undefined))).toEqual(["日記", "c.md"]);
  });

  test("is found at any level", () => {
    expect(names(entriesIn(tree, childPath(undefined, "日記/舊")))).toEqual(["a.md"]);
  });

  test("is nothing where no folder is", () => {
    expect(entriesIn(tree, childPath(undefined, "c.md"))).toEqual([]);
    expect(entriesIn(tree, childPath(undefined, "日記/新"))).toEqual([]);
  });
});

test("every folder of the tree is found, each before those in it", () => {
  const tree = [folder("a", [folder("a/b", [folder("a/b/c", [])])]), folder("d", []), file("e.md")];
  expect(foldersIn(tree)).toEqual(["a", "a/b", "a/b/c", "d"]);
});
