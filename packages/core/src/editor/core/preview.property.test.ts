import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { vaultFilesOfPaths } from "../../core/links/index.ts";
import { childPath, type NotePath } from "../../core/vault/index.ts";
import { previewOf } from "./index.ts";

const path = (raw: string): NotePath => childPath(undefined, raw);

const PATHS = ["日記/散步.md", "a.png", "附件/a.png", "附件/b.jpg", "a.png.md", "讀書筆記.md"];

/** Pieces of a line: the embeds and links a vault's files could matter to, and what goes around them. */
const piece = fc.oneof(
  fc.constantFrom(
    "![[a.png]]",
    "![[a.png|300]]",
    "![[附件/b.jpg]]",
    "![[讀書筆記#第一章]]",
    "![圖](a.png)",
    "![](https://example.com/c.png)",
    "[![圖](a.png)](https://example.com)",
    "[[讀書筆記]]",
    "[文章](讀書筆記.md)",
  ),
  fc.constantFrom("# ", "- ", "> ", "**", "`", "```", "---", "|", " ", "散步", "[", "]", "!"),
  fc.string({ unit: "grapheme", maxLength: 4 }),
);

const text = fc
  .array(
    fc.array(piece, { maxLength: 4 }).map((pieces) => pieces.join("")),
    { maxLength: 6 },
  )
  .map((lines) => lines.join("\n"));

const files = fc.subarray(PATHS).map((paths) => vaultFilesOfPaths(paths.map(path)));

describe("the preview of any note", () => {
  test("has the same first line whatever files the vault holds", () => {
    fc.assert(
      fc.property(text, files, files, (written, some, others) => {
        const note = { path: path("日記/散步.md"), text: written };
        expect(previewOf(some, note).firstLine).toBe(previewOf(others, note).firstLine);
      }),
    );
  });
});
