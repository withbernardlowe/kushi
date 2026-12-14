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

  test("a name no file has finds nothing", () => {
    expect(resolve(["散步.md", "咖啡豆.jpg"], "散步.md", "咖啡.jpg")).toBeUndefined();
  });

  test("a note is found without `.md`, other files only with their extension", () => {
    expect(resolve(["日記/想法.md", "散步.md"], "散步.md", "想法")).toBe("日記/想法.md");
    expect(resolve(["日記/想法.md", "散步.md"], "散步.md", "想法.md")).toBe("日記/想法.md");
    expect(resolve(["咖啡豆.jpg", "散步.md"], "散步.md", "咖啡豆")).toBeUndefined();
  });

  test("names are found without regard to case", () => {
    expect(resolve(["附件/Coffee.PNG", "散步.md"], "散步.md", "coffee.png")).toBe(
      "附件/Coffee.PNG",
    );
    expect(resolve(["專案/Kushi.md", "散步.md"], "散步.md", "KUSHI")).toBe("專案/Kushi.md");
  });

  test("of files sharing a name, the one with the shortest path is found", () => {
    const paths = ["日記/2026/a.png", "附件/a.png", "日記/散步.md"];
    expect(resolve(paths, "日記/散步.md", "a.png")).toBe("附件/a.png");
    expect(resolve([...paths, "a.png"], "日記/散步.md", "a.png")).toBe("a.png");
  });

  test("of paths equally short, the first in dictionary order is found", () => {
    const paths = ["b/a.png", "c/A.png", "a/a.png", "散步.md"];
    expect(resolve(paths, "散步.md", "a.png")).toBe("a/a.png");
  });

  test("a file in a dot folder is not found", () => {
    expect(resolve([".obsidian/a.png", "散步.md"], "散步.md", "a.png")).toBeUndefined();
    expect(resolve([".obsidian/a.png", "散步.md"], "散步.md", ".obsidian/a.png")).toBeUndefined();
    expect(resolve([".git/a.png", "散步.md"], "散步.md", "./.git/a.png")).toBeUndefined();
  });

  test("a path is found from the vault's root, not from the note's folder", () => {
    const paths = ["附件/a.png", "日記/附件/a.png", "日記/散步.md"];
    expect(resolve(paths, "日記/散步.md", "附件/a.png")).toBe("附件/a.png");
    expect(resolve(paths, "日記/散步.md", "日記/附件/A.PNG")).toBe("日記/附件/a.png");
    expect(resolve(["日記/想法.md", "散步.md"], "散步.md", "日記/想法")).toBe("日記/想法.md");
  });

  test("a path is found only where it is written, not as the end of a longer path", () => {
    expect(resolve(["日記/附件/a.png", "散步.md"], "散步.md", "附件/a.png")).toBeUndefined();
  });

  test("a path starting with `./` or `../` is found from the note's folder", () => {
    const paths = ["a.png", "日記/a.png", "日記/2026/a.png", "日記/2026/散步.md"];
    expect(resolve(paths, "日記/2026/散步.md", "./a.png")).toBe("日記/2026/a.png");
    expect(resolve(paths, "日記/2026/散步.md", "../a.png")).toBe("日記/a.png");
    expect(resolve(paths, "日記/2026/散步.md", "../../a.png")).toBe("a.png");
    expect(resolve(paths, "日記/2026/散步.md", ".././../日記/./A.png")).toBe("日記/a.png");
    expect(resolve(["散步.md", "a.png"], "散步.md", "./a.png")).toBe("a.png");
  });

  test("a relative path finds nothing where the file is not", () => {
    const paths = ["a.png", "日記/散步.md"];
    expect(resolve(paths, "日記/散步.md", "./a.png")).toBeUndefined();
  });

  test("a relative path above the vault's root finds nothing", () => {
    const paths = ["a.png", "日記/散步.md"];
    expect(resolve(paths, "日記/散步.md", "../../a.png")).toBeUndefined();
    expect(resolve(paths, "日記/散步.md", "../../日記/../a.png")).toBeUndefined();
  });
});
