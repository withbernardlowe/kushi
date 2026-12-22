import { describe, expect, test } from "vitest";
import { notePath } from "../core/vault/vault-contract.ts";
import { applyChanges } from "./file-list.ts";
import type { ListEntry } from "./protocol.ts";

const file = (path: string, version = "1"): ListEntry => ({
  kind: "file",
  path: notePath(path),
  version,
  hash: `hash-${version}`,
});
const folder = (path: string): ListEntry => ({ kind: "folder", path: notePath(path) });

const paths = (entries: readonly ListEntry[]) =>
  entries.map((entry) => `${entry.kind} ${entry.path}`).toSorted();

describe("a file list kept on the device", () => {
  test("takes a file another device created, and its new version when written", () => {
    const listed = applyChanges(
      [file("a.md")],
      [
        { type: "create", entry: folder("新的") },
        { type: "create", entry: file("新的/b.md", "2") },
        { type: "write", path: notePath("a.md"), version: "3", hash: "hash-3", reason: "edit" },
      ],
    );
    expect(listed.toSorted((x, y) => x.path.localeCompare(y.path))).toEqual([
      file("a.md", "3"),
      folder("新的"),
      file("新的/b.md", "2"),
    ]);
  });

  test("a write without a modification time (an older server's) leaves the last one known", () => {
    const listed = applyChanges(
      [{ kind: "file", path: notePath("a.md"), version: "1", hash: "hash-1", modifiedAt: 1000 }],
      [{ type: "write", path: notePath("a.md"), version: "2", hash: "hash-2", reason: "edit" }],
    );
    expect(listed).toEqual([
      { kind: "file", path: "a.md", version: "2", hash: "hash-2", modifiedAt: 1000 },
    ]);
  });

  test("drops what was deleted", () => {
    const listed = applyChanges(
      [folder("舊的"), file("舊的/b.md"), file("a.md")],
      [
        { type: "delete", path: notePath("舊的/b.md") },
        { type: "delete", path: notePath("舊的") },
      ],
    );
    expect(paths(listed)).toEqual(["file a.md"]);
  });

  test("moves a file, keeping its version", () => {
    const listed = applyChanges(
      [file("a.md", "7")],
      [{ type: "moveFile", from: notePath("a.md"), to: notePath("b.md") }],
    );
    expect(listed).toEqual([file("b.md", "7")]);
  });

  test("moves a folder with everything inside it from one event, and nothing beside it", () => {
    const listed = applyChanges(
      [folder("專案"), folder("專案/子"), file("專案/子/a.md"), file("專案二/b.md")],
      [{ type: "moveFolder", from: notePath("專案"), to: notePath("封存/專案") }],
    );
    expect(paths(listed)).toEqual([
      "file 封存/專案/子/a.md",
      "file 專案二/b.md",
      "folder 封存/專案",
      "folder 封存/專案/子",
    ]);
  });
});
