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

  test("paths are left for now", () => {
    expect(
      rewritten(
        { "日記/想法.md": "", "a.md": "[[日記/想法]] [[./日記/想法]]" },
        { "日記/想法.md": "日記/靈感.md" },
      ),
    ).toEqual({});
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
