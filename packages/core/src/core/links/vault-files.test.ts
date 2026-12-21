import { describe, expect, test } from "vitest";
import { childPath, type NotePath } from "../vault/index.ts";
import { filesAfterMoves, hasNoteNamed, resolveLink, vaultFilesOf } from "./index.ts";
import { treeOf } from "./testing.ts";

const path = (raw: string): NotePath => childPath(undefined, raw);

describe("the files of a vault after moves", () => {
  test("hold each moved file at its new path and every other file where it was", () => {
    const before = vaultFilesOf(treeOf(["想法.md", "日記/散步.md", "附件/a.png"]));
    const after = filesAfterMoves(
      before,
      new Map([
        [path("想法.md"), path("日記/靈感.md")],
        [path("附件/a.png"), path("b.png")],
      ]),
    );
    expect(after.targets.map((target) => target.path).toSorted()).toEqual(
      ["b.png", "日記/散步.md", "日記/靈感.md"].toSorted(),
    );
    expect(resolveLink(after, path("x.md"), "靈感")).toBe("日記/靈感.md");
    expect(resolveLink(after, path("x.md"), "想法")).toBeUndefined();
    expect(after.targets.find((target) => target.path === "日記/靈感.md")?.names[0]?.text).toBe(
      "靈感",
    );
  });

  test("are the same files when nothing moves", () => {
    const before = vaultFilesOf(treeOf(["想法.md", "日記/散步.md"]));
    expect(filesAfterMoves(before, new Map()).targets).toEqual(before.targets);
  });
});

describe("whether a note has the name typed", () => {
  const files = vaultFilesOf(treeOf(["會議記錄 12-10.md", "日記/Today.md", "ＡＢＣ.md", "圖.png"]));

  test("only a note named exactly so has it", () => {
    expect(hasNoteNamed(files, "會議記錄 12-10")).toBe(true);
    expect(hasNoteNamed(files, "會議")).toBe(false);
    expect(hasNoteNamed(files, "")).toBe(false);
  });

  test("punctuation and spaces count, though a search does not match them", () => {
    expect(hasNoteNamed(files, "會議記錄1210")).toBe(false);
    expect(hasNoteNamed(files, "會議記錄 1210")).toBe(false);
  });

  test("letters in another case or width are the same name", () => {
    expect(hasNoteNamed(files, "today")).toBe(true);
    expect(hasNoteNamed(files, "abc")).toBe(true);
  });

  test("files other than notes do not count", () => {
    expect(hasNoteNamed(files, "圖")).toBe(false);
    expect(hasNoteNamed(files, "圖.png")).toBe(false);
  });

  test("a name with `/` is a path from the top", () => {
    expect(hasNoteNamed(files, "日記/today")).toBe(true);
    expect(hasNoteNamed(files, "工作/today")).toBe(false);
  });

  test("spaces around it and `.md` typed after it do not count", () => {
    expect(hasNoteNamed(files, " Today ")).toBe(true);
    expect(hasNoteNamed(files, "Today.md")).toBe(true);
  });
});
