import { describe, expect, test } from "vitest";
import { childPath, type NotePath } from "../vault/index.ts";
import { filesAfterMoves, resolveLink, vaultFilesOf } from "./index.ts";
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
