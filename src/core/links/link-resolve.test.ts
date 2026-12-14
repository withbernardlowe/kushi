import { describe, expect, test } from "vitest";
import { childPath } from "../vault/index.ts";
import { resolveLink, vaultFilesOf } from "./index.ts";
import { treeOf } from "./testing.ts";

/** The file `destination`, written in the note at `from`, points to in a vault holding `paths`. */
const resolve = (paths: readonly string[], from: string, destination: string) =>
  resolveLink(vaultFilesOf(treeOf(paths)), childPath(undefined, from), destination);

// What Obsidian finds for an internal link or an embed (ADR 0007).
describe("resolving an internal link", () => {
  test("a name alone finds the file of that name wherever it is", () => {
    expect(resolve(["日記/散步.md", "附件/咖啡豆.jpg"], "日記/散步.md", "咖啡豆.jpg")).toBe(
      "附件/咖啡豆.jpg",
    );
  });
});
