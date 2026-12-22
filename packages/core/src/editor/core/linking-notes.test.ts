import { describe, expect, test } from "vitest";
import { vaultFilesOf } from "../../core/links/index.ts";
import { treeOf } from "../../core/links/testing.ts";
import { childPath, type NotePath } from "../../core/vault/index.ts";
import { notesLinkingTo } from "./index.ts";

const path = (raw: string): NotePath => childPath(undefined, raw);

/**
 * The notes of a vault whose files are `files` (a note's text, any other
 * file's `null`) that link to any of `targets`.
 */
const linking = (
  files: Readonly<Record<string, string | null>>,
  ...targets: readonly string[]
): readonly string[] =>
  notesLinkingTo(
    vaultFilesOf(treeOf(Object.keys(files))),
    Object.entries(files).flatMap(([raw, text]) =>
      text === null ? [] : [{ path: path(raw), text }],
    ),
    new Set(targets.map(path)),
  );

describe("the notes linking to files", () => {
  test("a note with [[name]] links to that note, one without does not", () => {
    expect(
      linking({ "想法.md": "", "日記.md": "見 [[想法]]。\n", "清單.md": "想法\n" }, "想法.md"),
    ).toEqual(["日記.md"]);
  });

  test("a note linking to itself does not count", () => {
    expect(linking({ "想法.md": "[[想法]] [[#第一節]]" }, "想法.md")).toEqual([]);
  });

  test("the notes of a folder linking to each other do not count, those outside it do", () => {
    expect(
      linking(
        { "工作/a.md": "[[b]]", "工作/b.md": "[[a]]", "日記.md": "[[b]]" },
        "工作/a.md",
        "工作/b.md",
      ),
    ).toEqual(["日記.md"]);
  });

  test("every kind of link counts, with an alias, a heading, a size or a title", () => {
    expect(
      linking(
        {
          "附件/圖 1.png": null,
          "想法.md": "",
          "別名.md": "[[想法#第一節|那篇]]",
          "嵌入.md": "前文 ![[想法#第一節]]",
          "圖片.md": "![[圖 1.png|300]]",
          "連結.md": '[那篇](想法.md#第一節 "標題")',
          "說明.md": "![說明](附件/圖%201.png)",
          "角括號.md": "![說明](<附件/圖 1.png>)",
          "清單.md": "- [ ] 看 [[想法]]",
        },
        "想法.md",
        "附件/圖 1.png",
      ),
    ).toEqual(["別名.md", "嵌入.md", "圖片.md", "連結.md", "說明.md", "角括號.md", "清單.md"]);
  });

  test("what looks like a link in a code block, a code span or the frontmatter does not count", () => {
    expect(
      linking(
        {
          "想法.md": "",
          "區塊.md": "```\n[[想法]]\n[那篇](想法.md)\n```\n",
          "行內.md": "`[[想法]]` `[那篇](想法.md)`",
          "屬性.md": '---\nup: "[[想法]]"\n---\n內文\n',
          "屬性 BOM.md": '\uFEFF---\nup: "[[想法]]"\n---\n內文\n',
        },
        "想法.md",
      ),
    ).toEqual([]);
  });

  test("links to no file and to a web page do not count", () => {
    expect(
      linking(
        {
          "想法.md": "",
          "日記.md": "[[不存在]] [那篇](不存在.md) [網頁](https://example.com/想法.md)",
        },
        "想法.md",
      ),
    ).toEqual([]);
  });

  test("a name two notes share links to the one with the shortest path", () => {
    const files = {
      "想法.md": "",
      "工作/想法.md": "",
      "日記.md": "[[想法]]",
      "清單.md": "[[工作/想法]]",
    };
    expect(linking(files, "想法.md")).toEqual(["日記.md"]);
    expect(linking(files, "工作/想法.md")).toEqual(["清單.md"]);
  });

  test("a path from the note's folder is resolved from there", () => {
    const files = {
      "工作/想法.md": "",
      "想法.md": "",
      "工作/日記.md": "[[./想法]]",
      "工作/清單.md": "[那篇](../想法.md)",
    };
    expect(linking(files, "工作/想法.md")).toEqual(["工作/日記.md"]);
    expect(linking(files, "想法.md")).toEqual(["工作/清單.md"]);
  });
});
