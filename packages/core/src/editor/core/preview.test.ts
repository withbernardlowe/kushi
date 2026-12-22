import { describe, expect, test } from "vitest";
import { vaultFilesOfPaths } from "../../core/links/index.ts";
import { childPath, type NotePath } from "../../core/vault/index.ts";
import { previewOf } from "./index.ts";

const path = (raw: string): NotePath => childPath(undefined, raw);

const NO_FILES = vaultFilesOfPaths([]);

/** The first body line of a note at `at` holding `lines`. */
const firstLine = (lines: readonly string[], at = "日記/散步.md"): string | undefined =>
  previewOf(NO_FILES, { path: path(at), text: lines.join("\n") }).firstLine;

describe("a preview's first body line", () => {
  test("is the first line with text, after blank lines", () => {
    expect(firstLine(["", "  ", "今天走到河邊。", "第二行"])).toBe("今天走到河邊。");
  });

  test("skips the frontmatter", () => {
    expect(firstLine(["---", "tags:", "  - 生活", "---", "", "內文"])).toBe("內文");
    expect(firstLine(["\uFEFF---", "a: 1", "---", "內文"])).toBe("內文");
  });

  test("skips a heading that says the note's name, at any level", () => {
    expect(firstLine(["# 散步", "", "內文"])).toBe("內文");
    expect(firstLine(["## **散步** ##", "內文"])).toBe("內文");
  });

  test("tells names apart as the vault does: without case or full-width forms", () => {
    expect(firstLine(["# ＫＵＳＨＩ notes", "內文"], "Kushi Notes.md")).toBe("內文");
  });

  test("keeps a heading that says something else, and body text that says the name", () => {
    expect(firstLine(["# 散步的路線", "內文"])).toBe("散步的路線");
    expect(firstLine(["散步", "內文"])).toBe("散步");
  });

  test.each([
    ["### 標題 ###", "標題"],
    ["- 項目", "項目"],
    ["* 項目", "項目"],
    ["  + 項目", "項目"],
    ["12. 項目", "項目"],
    ["- [ ] 買牛奶", "買牛奶"],
    ["- [x] 買牛奶", "買牛奶"],
    ["- [-] 買牛奶", "買牛奶"],
    ["> 引用", "引用"],
    ["> > - [ ] 引用裡的任務", "引用裡的任務"],
    ["這是**粗體**和*斜體*", "這是粗體和斜體"],
    ["***粗斜體***", "粗斜體"],
    ["==螢光==與~~刪除~~", "螢光與刪除"],
    ["執行 `pnpm check` 看看", "執行 pnpm check 看看"],
    ['看 [這篇**文章**](https://example.com "標題")。', "看 這篇文章。"],
    ["https://example.com/a", "https://example.com/a"],
    ["見 [[讀書筆記]]", "見 讀書筆記"],
    ["見 [[讀書筆記#第一章|第一章]]", "見 第一章"],
    ["見 [[讀書筆記#第一章]]", "見 讀書筆記 › 第一章"],
    ["![[讀書筆記]]", "讀書筆記"],
    ["- 見 ![[讀書筆記#第一章]]", "見 讀書筆記 › 第一章"],
    ["![[讀書筆記|書]]和![[a.png]]![[影片.mp4]]", "書和影片.mp4"],
    ["`![[讀書筆記]]`", "![[讀書筆記]]"],
    ["| 項目 | 狀態 |", "項目 狀態"],
    ["  2*3*4 = 24  ", "2*3*4 = 24"],
  ])("%s reads %s", (line, text) => {
    expect(firstLine([line])).toBe(text);
  });

  test("skips lines that are marks alone", () => {
    expect(firstLine(["---", "- ", "- [ ] ", "#", "> ", "|---|---|", "內文"])).toBe("內文");
  });

  test("is a code block's content as written, not its fence", () => {
    expect(firstLine(["```ts", "const a = **b**;", "```"])).toBe("const a = **b**;");
  });

  test("skips lines of images only, and leaves an image out of the text around it", () => {
    expect(firstLine(["![[a.png]]", "- ![圖](b.png)", "![](https://example.com/c)", "內文"])).toBe(
      "內文",
    );
    expect(firstLine(["看這張 ![[a.png]] 很美"])).toBe("看這張 很美");
  });

  test("takes an image that is a link's text for an image, the link going with it", () => {
    expect(
      firstLine([
        "[![圖](a.png)](https://example.com)",
        '- **[![](https://example.com/c)](https://example.com "標題")**',
        "[![[a.png]]](https://example.com) ![[b.png]]",
        "內文",
      ]),
    ).toBe("內文");
    expect(firstLine(["[![圖](a.png) 看**大圖**](https://example.com)。"])).toBe("看大圖。");
  });

  test("reads a note with CRLF line endings", () => {
    expect(firstLine(["---\r", "a: 1\r", "---\r", "# 散步\r", "內文\r", ""])).toBe("內文");
  });

  test.each([
    ["an empty note", []],
    ["a note of blank lines", ["", " ", "\t"]],
    ["a note of frontmatter only", ["---", "tags: 生活", "---", ""]],
    ["a note of its name only", ["# 散步", ""]],
    ["a note of images only", ["![[a.png]]", "", "![圖](b.png)"]],
  ])("%s has none", (_, lines) => {
    expect(firstLine(lines)).toBeUndefined();
  });
});

const FILES = vaultFilesOfPaths(
  ["日記/散步.md", "日記/河邊.png", "附件/a.png", "附件/我的 照片.jpg", "附件/c.png.md"].map(path),
);

/** The image of the note `日記/散步.md` holding `lines`. */
const image = (...lines: string[]): string | undefined =>
  previewOf(FILES, { path: path("日記/散步.md"), text: lines.join("\n") }).image;

describe("a preview's image", () => {
  test("is the file ![[ ]] or ![ ]( ) points to, found as the editor finds it", () => {
    expect(image("![[a.png|300]]")).toBe("附件/a.png");
    expect(image("![[附件/A.PNG]]")).toBe("附件/a.png");
    expect(image("![[./河邊.png]]")).toBe("日記/河邊.png");
    expect(image("![圖](附件/a.png)")).toBe("附件/a.png");
    expect(image("![圖](河邊.png)")).toBe("日記/河邊.png");
    expect(image("![圖](../附件/我的%20照片.jpg)")).toBe("附件/我的 照片.jpg");
    expect(image('![圖](<附件/我的 照片.jpg> "標題")')).toBe("附件/我的 照片.jpg");
  });

  test("is the first of several, across lines and within one", () => {
    expect(image("內文", "", "- ![[河邊.png]]", "![[a.png]]")).toBe("日記/河邊.png");
    expect(image("![[a.png]] ![[河邊.png]]")).toBe("附件/a.png");
  });

  test("is never one from the web", () => {
    expect(image("![](https://example.com/a.png)")).toBeUndefined();
    expect(image("![](https://example.com/a.png)", "![[a.png]]")).toBe("附件/a.png");
    expect(image("![](https://example.com/a.png) ![[a.png]]")).toBe("附件/a.png");
  });

  test("skips an embed no image of the vault answers to", () => {
    expect(image("![[不存在.png]]", "![[a.png]]")).toBe("附件/a.png");
    expect(image("![[散步]]", "![[c.png]]", "![[a.png]]")).toBe("附件/a.png");
  });

  test("is not one written in a code block, a code span or the frontmatter", () => {
    expect(
      image("---", 'cover: "![[a.png]]"', "---", "```", "![[a.png]]", "```", "`![[a.png]]`"),
    ).toBeUndefined();
  });

  test("comes with the first body line, whichever is written first", () => {
    const preview = { firstLine: "內文", image: "附件/a.png" };
    const at = path("日記/散步.md");
    expect(previewOf(FILES, { path: at, text: "![[a.png]]\n內文\n第二行" })).toEqual(preview);
    expect(previewOf(FILES, { path: at, text: "內文\n第二行\n![[a.png]]" })).toEqual(preview);
  });
});
