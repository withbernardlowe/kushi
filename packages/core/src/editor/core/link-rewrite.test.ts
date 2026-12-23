import { describe, expect, test } from "vitest";
import { filesAfterMoves, vaultFilesOf } from "../../core/links/index.ts";
import { treeOf } from "../../core/links/testing.ts";
import { childPath, type NotePath } from "../../core/vault/index.ts";
import { linkReplacements, rewriteLinks } from "./index.ts";

const path = (raw: string): NotePath => childPath(undefined, raw);

/**
 * The notes of a vault whose files are `files` (a note's text, any other
 * file's `null`) rewritten for `moves`: each rewritten note's path before
 * the moves and its new text.
 */
const rewritten = (
  files: Readonly<Record<string, string | null>>,
  moves: Readonly<Record<string, string>>,
): Record<string, string> => {
  const before = vaultFilesOf(treeOf(Object.keys(files)));
  const moving = new Map(Object.entries(moves).map(([from, to]) => [path(from), path(to)]));
  const notes = Object.entries(files).flatMap(([raw, text]) =>
    text === null ? [] : [{ path: path(raw), text }],
  );
  const rewrites = rewriteLinks(
    { before, after: filesAfterMoves(before, moving), moves: moving },
    notes,
  );
  return Object.fromEntries(rewrites.map((rewrite) => [rewrite.path, rewrite.text]));
};

describe("rewriting links written as a name alone for a move", () => {
  test("[[old name]] becomes [[new name]]", () => {
    expect(
      rewritten({ "想法.md": "", "日記.md": "見 [[想法]]。\n" }, { "想法.md": "靈感.md" }),
    ).toEqual({ "日記.md": "見 [[靈感]]。\n" });
  });

  test("an alias, a heading and a block are kept", () => {
    expect(
      rewritten(
        {
          "想法.md": "",
          "日記.md": "[[想法|那篇]] [[想法#第一節]] [[想法#^abc123]] [[想法#第一節|那節]]",
        },
        { "想法.md": "靈感.md" },
      ),
    ).toEqual({ "日記.md": "[[靈感|那篇]] [[靈感#第一節]] [[靈感#^abc123]] [[靈感#第一節|那節]]" });
  });

  test("in a table, the \\ before an alias's | is kept", () => {
    expect(
      rewritten({ "想法.md": "", "日記.md": "| [[想法\\|那篇]] |" }, { "想法.md": "靈感.md" }),
    ).toEqual({ "日記.md": "| [[靈感\\|那篇]] |" });
  });

  test("an image embed keeps its size, and any other file's embed is rewritten too", () => {
    expect(
      rewritten(
        {
          "附件/a.png": null,
          "想法.md": "",
          "x.pdf": null,
          "日記.md": "![[a.png|300]]\n![[想法#節]] ![[x.pdf]]",
        },
        { "附件/a.png": "附件/b.png", "想法.md": "靈感.md", "x.pdf": "y.pdf" },
      ),
    ).toEqual({ "日記.md": "![[b.png|300]]\n![[靈感#節]] ![[y.pdf]]" });
  });

  test("a name written with .md is written without it", () => {
    expect(
      rewritten({ "想法.md": "", "日記.md": "[[想法.md]]" }, { "想法.md": "靈感.md" }),
    ).toEqual({
      "日記.md": "[[靈感]]",
    });
  });

  test("a name the move makes shared is written with the whole path", () => {
    expect(
      rewritten(
        { "日記/想法.md": "", "工作/靈感.md": "", "a.md": "[[想法]] [[靈感]]" },
        { "日記/想法.md": "日記/靈感.md" },
      ),
    ).toEqual({ "a.md": "[[日記/靈感]] [[靈感]]" });
  });

  test("a link a shallower file takes over is written to point back to its own file", () => {
    // [[想法]] pointed to 日記/想法.md, the shortest path of that name;
    // moved to the root, 工作/深/想法.md is shorter now and takes the name
    // (ADR 0007), so the link is written with its file's whole path.
    expect(
      rewritten(
        { "日記/想法.md": "", "工作/深/想法.md": "", "a.md": "[[想法]]" },
        { "工作/深/想法.md": "想法.md" },
      ),
    ).toEqual({ "a.md": "[[日記/想法]]" });
  });

  test("a link that pointed to no file stays as it is", () => {
    expect(
      rewritten({ "想法.md": "", "a.md": "[[不存在]] [[想法]]" }, { "想法.md": "靈感.md" }),
    ).toEqual({ "a.md": "[[不存在]] [[靈感]]" });
    expect(rewritten({ "想法.md": "", "a.md": "[[不存在]]" }, { "想法.md": "靈感.md" })).toEqual(
      {},
    );
  });

  test("a note none of whose links change is left out", () => {
    expect(
      rewritten({ "想法.md": "", "a.md": "[[寫作]]", "寫作.md": "" }, { "想法.md": "靈感.md" }),
    ).toEqual({});
  });

  test("links in a code block, a code span or the frontmatter stay as they are", () => {
    const text = '---\nup: "[[想法]]"\n---\n`[[想法]]`\n```\n[[想法]]\n```\n[[想法]]';
    expect(rewritten({ "想法.md": "", "a.md": text }, { "想法.md": "靈感.md" })).toEqual({
      "a.md": text.slice(0, -"[[想法]]".length) + "[[靈感]]",
    });
  });

  test("a BOM, CRLF and spaces at line ends are kept", () => {
    const text = "﻿[[想法]] \r\n- [[想法]]\t\r\n";
    expect(rewritten({ "想法.md": "", "a.md": text }, { "想法.md": "靈感.md" })).toEqual({
      "a.md": "﻿[[靈感]] \r\n- [[靈感]]\t\r\n",
    });
  });

  test("the moved note's own links are rewritten too, from its path before the move", () => {
    expect(
      rewritten({ "想法.md": "[[想法]] [[寫作]]", "寫作.md": "" }, { "想法.md": "日記/靈感.md" }),
    ).toEqual({ "想法.md": "[[靈感]] [[寫作]]" });
  });
});

describe("rewriting links written as a path for a move", () => {
  test("a path from the vault's root is written as the new whole path, leaving out .md as it did", () => {
    expect(
      rewritten(
        {
          "日記/想法.md": "",
          "附件/a.png": null,
          "a.md": "[[日記/想法]] [[日記/想法.md#節|那節]] ![[附件/a.png|300]]",
        },
        { "日記/想法.md": "工作/靈感.md", "附件/a.png": "圖/b.png" },
      ),
    ).toEqual({ "a.md": "[[工作/靈感]] [[工作/靈感.md#節|那節]] ![[圖/b.png|300]]" });
  });

  test("a path from the note's folder is written from the note's folder", () => {
    expect(
      rewritten(
        {
          "日記/想法.md": "",
          "寫作.md": "",
          "日記/a.md": "[[./想法]] [[../寫作.md]]",
        },
        { "日記/想法.md": "工作/想法.md", "寫作.md": "日記/寫作.md" },
      ),
    ).toEqual({ "日記/a.md": "[[../工作/想法]] [[./寫作.md]]" });
  });

  test("a moved note's paths from its folder are written from where it moved, though their files stay", () => {
    expect(
      rewritten(
        {
          "日記/想法.md": "",
          "寫作.md": "",
          "日記/a.md": "[[./想法]] [[../寫作]] [[日記/想法]] [[寫作]]",
        },
        { "日記/a.md": "日記/深/a.md" },
      ),
    ).toEqual({ "日記/a.md": "[[../想法]] [[../../寫作]] [[日記/想法]] [[寫作]]" });
  });
});

describe("rewriting standard Markdown links for a move", () => {
  test("[text](path) and ![alt](path) are written with the new path, keeping .md, a title and a heading as they were", () => {
    expect(
      rewritten(
        {
          "日記/想法.md": "",
          "附件/a.png": null,
          "x.pdf": null,
          "a.md": '[那篇](日記/想法.md "標題") [節](日記/想法#一) ![圖](附件/a.png) ![檔](x.pdf)',
        },
        { "日記/想法.md": "工作/靈感.md", "附件/a.png": "圖/b.png", "x.pdf": "檔案/y.pdf" },
      ),
    ).toEqual({
      "a.md": '[那篇](工作/靈感.md "標題") [節](工作/靈感#一) ![圖](圖/b.png) ![檔](檔案/y.pdf)',
    });
  });

  test("a destination in < > stays in them, and one written with %XX is written with %XX the same way", () => {
    expect(
      rewritten(
        {
          "我的 想法.md": "",
          "附件/a b.png": null,
          "note one.md": "",
          "a.md": "[x](<我的 想法.md>) ![y](附件/a%20b.png) [z](note%20one.md)",
        },
        {
          "我的 想法.md": "你的 想法.md",
          "附件/a b.png": "附件/c d.png",
          "note one.md": "筆記 一.md",
        },
      ),
    ).toEqual({
      "a.md": "[x](<你的 想法.md>) ![y](附件/c%20d.png) [z](%E7%AD%86%E8%A8%98%20%E4%B8%80.md)",
    });
  });

  test("a path that needs escaping gets %20 when it had none", () => {
    expect(
      rewritten({ "想法.md": "", "a.md": "[x](想法.md)" }, { "想法.md": "我的 想法.md" }),
    ).toEqual({ "a.md": "[x](我的%20想法.md)" });
  });

  test("a path from the note's folder is written from it, whether it starts with ./ or not", () => {
    expect(
      rewritten(
        {
          "日記/想法.md": "",
          "日記/圖.png": null,
          "日記/a.md": "[x](./想法.md) ![y](圖.png)",
        },
        { "日記/想法.md": "工作/想法.md", "日記/圖.png": "日記/附件/圖.png" },
      ),
    ).toEqual({ "日記/a.md": "[x](../工作/想法.md) ![y](附件/圖.png)" });
  });

  test("a moved note's paths from its folder are written from where it moved", () => {
    expect(
      rewritten(
        { "寫作.md": "", "日記/a.md": "[x](../寫作.md) [y](寫作.md)" },
        { "日記/a.md": "a.md" },
      ),
    ).toEqual({ "日記/a.md": "[x](./寫作.md) [y](寫作.md)" });
  });

  test("web links, links in code and links to no file stay as they are", () => {
    const text =
      "[w](https://example.com/想法.md) `[c](想法.md)` [n](不存在.md)\n```\n[b](想法.md)\n```\n";
    expect(rewritten({ "想法.md": "", "a.md": text }, { "想法.md": "靈感.md" })).toEqual({});
  });
});

describe("the replacements of a note's links", () => {
  test("cover the file part of each link alone, in the text as given, a BOM a column of line 0", () => {
    const before = vaultFilesOf(treeOf(["想法.md", "a.md"]));
    const moves = new Map([[path("想法.md"), path("靈感.md")]]);
    expect(
      linkReplacements(
        { before, after: filesAfterMoves(before, moves), moves },
        path("a.md"),
        "﻿[[想法#節|別名]]\n x ![[想法]]",
      ),
    ).toEqual([
      { line: 0, from: 3, to: 5, text: "靈感" },
      { line: 1, from: 6, to: 8, text: "靈感" },
    ]);
  });
});
