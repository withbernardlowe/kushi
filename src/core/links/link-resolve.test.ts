import { describe, expect, test } from "vitest";
import { childPath } from "../vault/index.ts";
import { resolveLink, resolveMarkdownDestination, vaultFilesOf } from "./index.ts";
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

/** The file `destination`, written in `![…](destination)` in the note at `from`, points to in a vault holding `paths`. */
const resolveImage = (paths: readonly string[], from: string, destination: string) =>
  resolveMarkdownDestination(vaultFilesOf(treeOf(paths)), childPath(undefined, from), destination);

// What Obsidian finds for the destination of a standard Markdown image.
describe("resolving a standard Markdown image's destination", () => {
  test("a path is found from the vault's root first, then from the note's folder", () => {
    const paths = ["附件/a.png", "日記/附件/a.png", "日記/附件/b.png", "日記/散步.md"];
    expect(resolveImage(paths, "日記/散步.md", "附件/a.png")).toBe("附件/a.png");
    expect(resolveImage(paths, "日記/散步.md", "附件/b.png")).toBe("日記/附件/b.png");
    expect(resolveImage(paths, "日記/散步.md", "附件/c.png")).toBeUndefined();
  });

  test("a name alone is found at the root or in the note's folder, not elsewhere", () => {
    const paths = ["a.png", "日記/b.png", "附件/c.png", "日記/散步.md"];
    expect(resolveImage(paths, "日記/散步.md", "a.png")).toBe("a.png");
    expect(resolveImage(paths, "日記/散步.md", "b.png")).toBe("日記/b.png");
    expect(resolveImage(paths, "日記/散步.md", "c.png")).toBeUndefined();
  });

  test("a path starting with `./` or `../` is found from the note's folder", () => {
    const paths = ["a.png", "日記/a.png", "日記/散步.md"];
    expect(resolveImage(paths, "日記/散步.md", "./a.png")).toBe("日記/a.png");
    expect(resolveImage(paths, "日記/散步.md", "../a.png")).toBe("a.png");
    expect(resolveImage(paths, "日記/散步.md", "../../a.png")).toBeUndefined();
  });

  test("`%XX` escapes are decoded", () => {
    const paths = ["附件/我的 照片.png", "散步.md"];
    expect(resolveImage(paths, "散步.md", "附件/我的%20照片.png")).toBe("附件/我的 照片.png");
    expect(resolveImage(paths, "散步.md", "%E9%99%84%E4%BB%B6/我的%20照片.png")).toBe(
      "附件/我的 照片.png",
    );
  });

  test("a destination that is not a valid escape is looked up as written", () => {
    const paths = ["100%.png", "散步.md"];
    expect(resolveImage(paths, "散步.md", "100%.png")).toBe("100%.png");
  });

  test("a destination wrapped in `<>` is found without them", () => {
    const paths = ["附件/我的 照片.png", "散步.md"];
    expect(resolveImage(paths, "散步.md", "<附件/我的 照片.png>")).toBe("附件/我的 照片.png");
  });

  test("names are found without regard to case", () => {
    expect(resolveImage(["附件/A.png", "散步.md"], "散步.md", "附件/a.PNG")).toBe("附件/A.png");
  });
});
