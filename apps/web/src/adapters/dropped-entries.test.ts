import { expect, test } from "vitest";
import { panic } from "@kushi/core/lib/result/index.ts";
import { type DroppedEntry, readDropped } from "./dropped-entries.ts";

/** A dropped file, as `webkitGetAsEntry()` gives one. */
const fakeFile = (name: string, content = ""): DroppedEntry => ({
  isFile: true,
  isDirectory: false,
  name,
  file: (success) => success(new File([content], name)),
});

/**
 * A dropped folder. Like Chromium, its reader gives at most 100 entries a
 * call, and an empty batch once all are given; `opened` counts the readers made.
 */
const fakeFolder = (
  name: string,
  children: readonly DroppedEntry[],
  opened: { count: number } = { count: 0 },
): DroppedEntry => ({
  isFile: false,
  isDirectory: true,
  name,
  createReader: () => {
    opened.count += 1;
    let at = 0;
    return {
      readEntries: (success) => {
        const batch = children.slice(at, at + 100);
        at += batch.length;
        // Asynchronously, as browsers call back.
        setTimeout(() => success([...batch]), 0);
      },
    };
  },
});

const unwrap = <T>(result: { _tag: "Ok"; value: T } | { _tag: "Err"; error: unknown }): T =>
  result._tag === "Ok" ? result.value : panic("expected Ok", result.error);

test("reads a dropped folder level by level, with each file's size", async () => {
  const dropped = unwrap(
    await readDropped(
      [
        fakeFolder("aaa", [fakeFolder("bbb", []), fakeFile("ccc.md", "內容")]),
        fakeFile("x.png", "abc"),
      ],
      () => false,
    ),
  );
  expect(dropped.source).toEqual([
    {
      kind: "folder",
      name: "aaa",
      children: [
        { kind: "folder", name: "bbb", children: [] },
        { kind: "file", name: "ccc.md", size: 6 },
      ],
    },
    { kind: "file", name: "x.png", size: 3 },
  ]);
  expect(await dropped.files.get("aaa/ccc.md")?.text()).toBe("內容");
  expect(dropped.files.has("x.png")).toBe(true);
});

test("reads every entry of a folder holding more than 100, asking until the reader is done", async () => {
  const many = Array.from({ length: 250 }, (_, index) => fakeFile(`${index}.md`));
  const dropped = unwrap(await readDropped([fakeFolder("多", many)], () => false));
  const [folder] = dropped.source;
  expect(folder?.kind === "folder" && folder.children.length).toBe(250);
  expect(dropped.files.size).toBe(250);
});

test("never goes into an excluded folder, and keeps it so the plan can say it is left out", async () => {
  const inside = { count: 0 };
  const dropped = unwrap(
    await readDropped(
      [
        fakeFolder("筆記", [
          fakeFolder(".obsidian", [fakeFile("workspace.json")], inside),
          fakeFile(".DS_Store"),
          fakeFile("a.md"),
        ]),
      ],
      (from, kind) =>
        (kind === "folder" && from.endsWith(".obsidian")) || from.endsWith(".DS_Store"),
    ),
  );
  expect(inside.count).toBe(0);
  expect(dropped.source).toEqual([
    {
      kind: "folder",
      name: "筆記",
      children: [
        { kind: "folder", name: ".obsidian", children: [] },
        { kind: "file", name: ".DS_Store", size: 0 },
        { kind: "file", name: "a.md", size: 0 },
      ],
    },
  ]);
  expect([...dropped.files.keys()]).toEqual(["筆記/a.md"]);
});

test("a folder that cannot be read fails the whole read", async () => {
  const broken: DroppedEntry = {
    isFile: false,
    isDirectory: true,
    name: "壞的",
    createReader: () => ({
      readEntries: (_, failure) => failure?.(new DOMException("gone", "NotFoundError")),
    }),
  };
  const result = await readDropped([broken], () => false);
  expect(result._tag === "Err" && result.error._tag).toBe("DropReadFailed");
});
