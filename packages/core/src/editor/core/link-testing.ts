import * as fc from "fast-check";
import {
  resolveLink,
  resolveMarkdownDestination,
  type VaultFiles,
} from "../../core/links/index.ts";
import type { NotePath } from "../../core/vault/index.ts";

/** Vaults and notes with links in them, for the property tests of what reads a vault's links. */

/** Pieces names are made of: full-width and half-width, cases, Chinese, spaces. */
const namePiece = fc.constantFrom("a", "A", "ａ", "b", "1", "日", "記", " ", "é", "é");

export const name = fc
  .array(namePiece, { minLength: 1, maxLength: 3 })
  .map((pieces) => pieces.join("").trim() || "x");

const fileName = fc
  .tuple(name, fc.constantFrom(".md", ".md", ".png"))
  .map(([base, extension]) => base + extension);

export const filePath = fc
  .tuple(fc.array(name, { maxLength: 2 }), fileName)
  .map(([folders, file]) => [...folders, file].join("/"));

/** A vault's file paths, no two differing only in case (see link-resolve.property.test.ts). */
export const vaultPaths = fc.uniqueArray(filePath, {
  minLength: 1,
  maxLength: 12,
  selector: (raw) => raw.toLowerCase(),
});

/** The folders the files of `paths` are in, every level. */
export const foldersOf = (paths: readonly string[]): string[] => [
  ...new Set(
    paths.flatMap((raw) => {
      const segments = raw.split("/").slice(0, -1);
      return segments.map((_, index) => segments.slice(0, index + 1).join("/"));
    }),
  ),
];

/**
 * A piece of a note's text: plain text, a line break, a code span, or a
 * link: a `[[ ]]` or `![[ ]]` and what it names its file by, or a standard
 * Markdown link or image and the path of its destination, as written.
 */
export type Piece = {
  readonly text: string;
  readonly link?: { readonly syntax: "wiki" | "markdown"; readonly written: string };
};

/** `path` as written in a Markdown destination: with `%20`, with every non-ASCII character as `%XX`, as it is or in `<` `>`. */
const markdownPath = (raw: string): fc.Arbitrary<{ written: string; wrapped: boolean }> =>
  fc.constantFrom(
    { written: raw, wrapped: true },
    { written: raw.replaceAll(" ", "%20"), wrapped: false },
    { written: encodeURI(raw), wrapped: false },
    ...(raw.includes(" ") ? [] : [{ written: raw, wrapped: false }]),
  );

export const pieceOf = (destinations: readonly string[]): fc.Arbitrary<Piece> =>
  fc.oneof(
    fc.constantFrom("看", " ", "a", "日記", "\n", "\r\n", "\n# ", "\n- ", "\n> ").map((text) => ({
      text,
    })),
    fc.constantFrom(...destinations).map((written) => ({ text: `\`[[${written}]]\`` })),
    fc
      .tuple(
        fc.constantFrom(...destinations),
        fc.constantFrom("[[", "![["),
        fc.constantFrom("", "#節", "#^abc", "|別名", "|300", "#節|別名"),
      )
      .map(([written, open, tail]) => ({
        text: `${open}${written}${tail}]]`,
        link: { syntax: "wiki" as const, written },
      })),
    fc
      .tuple(
        fc.constantFrom(...destinations).chain(markdownPath),
        fc.constantFrom("[說明](", "![圖]("),
        fc.constantFrom("", "#節"),
        fc.constantFrom("", ' "標題"'),
      )
      .map(([{ written, wrapped }, open, heading, title]) => ({
        text: `${open}${wrapped ? `<${written}${heading}>` : `${written}${heading}`}${title})`,
        link: { syntax: "markdown" as const, written },
      })),
  );

/** `path`, a path from the vault's root, written from the folder of the note at `writer`. */
const relativeTo = (writer: string, raw: string): string => {
  const folders = writer.split("/").slice(0, -1);
  return `${folders.length === 0 ? "./" : "../".repeat(folders.length)}${raw}`;
};

/**
 * What the links of the note at `writer` name files by: the vault's files'
 * names and whole paths, with and without `.md`, paths from the note's
 * folder, and some no file has.
 */
export const destinationsIn = (paths: readonly string[], writer: string): string[] => [
  ...paths.flatMap((raw) => {
    const own = raw.slice(raw.lastIndexOf("/") + 1);
    const withoutMd = (text: string) => text.replace(/\.md$/, "");
    return [own, withoutMd(own), raw, withoutMd(raw), relativeTo(writer, withoutMd(raw))];
  }),
  "不存在",
  "b",
];

/** The file `link`, written in the note at `writer`, points to in `files`. */
export const resolved = (
  files: VaultFiles,
  writer: NotePath,
  link: NonNullable<Piece["link"]>,
): NotePath | undefined =>
  link.syntax === "wiki"
    ? resolveLink(files, writer, link.written)
    : resolveMarkdownDestination(files, writer, link.written);
