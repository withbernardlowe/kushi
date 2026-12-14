import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  filesAfterMoves,
  resolveLink,
  resolveMarkdownDestination,
  type VaultFiles,
  vaultFilesOf,
} from "../../core/links/index.ts";
import { treeOf } from "../../core/links/testing.ts";
import { childPath, type NotePath } from "../../core/vault/index.ts";
import { rewriteLinks } from "./index.ts";

const path = (raw: string): NotePath => childPath(undefined, raw);

/** Pieces names are made of: full-width and half-width, cases, Chinese, spaces. */
const namePiece = fc.constantFrom("a", "A", "ａ", "b", "1", "日", "記", " ", "é", "é");

const name = fc
  .array(namePiece, { minLength: 1, maxLength: 3 })
  .map((pieces) => pieces.join("").trim() || "x");

const fileName = fc
  .tuple(name, fc.constantFrom(".md", ".md", ".png"))
  .map(([base, extension]) => base + extension);

const filePath = fc
  .tuple(fc.array(name, { maxLength: 2 }), fileName)
  .map(([folders, file]) => [...folders, file].join("/"));

/** A vault's file paths, no two differing only in case (see link-resolve.property.test.ts). */
const vaultPaths = fc.uniqueArray(filePath, {
  minLength: 1,
  maxLength: 12,
  selector: (raw) => raw.toLowerCase(),
});

/** The folders the files of `paths` are in, every level. */
const foldersOf = (paths: readonly string[]): string[] => [
  ...new Set(
    paths.flatMap((raw) => {
      const segments = raw.split("/").slice(0, -1);
      return segments.map((_, index) => segments.slice(0, index + 1).join("/"));
    }),
  ),
];

/**
 * A move within the vault of `paths`, old path → new path: one file to
 * another path, or every file of a folder to another folder.
 */
const moveIn = (paths: readonly string[]): fc.Arbitrary<Map<string, string>> => {
  const oneFile = fc
    .tuple(fc.constantFrom(...paths), filePath)
    .map(([from, to]) => new Map([[from, to]]));
  const folders = foldersOf(paths);
  if (folders.length === 0) return oneFile;
  const folder = fc
    .tuple(fc.constantFrom(...folders), fc.array(name, { minLength: 1, maxLength: 2 }))
    .map(
      ([from, to]) =>
        new Map(
          paths
            .filter((raw) => raw.startsWith(`${from}/`))
            .map((raw) => [raw, `${to.join("/")}${raw.slice(from.length)}`]),
        ),
    );
  return fc.oneof(oneFile, folder);
};

/** Whether `moves` leaves the vault of `paths` with no two paths differing only in case. */
const canMove = (paths: readonly string[], moves: ReadonlyMap<string, string>): boolean => {
  const after = paths.map((raw) => moves.get(raw) ?? raw);
  const changes = [...moves].some(([from, to]) => from !== to);
  return changes && new Set(after.map((raw) => raw.toLowerCase())).size === paths.length;
};

/**
 * A piece of a note's text: plain text, a line break, a code span, or a
 * link: a `[[ ]]` or `![[ ]]` and what it names its file by, or a standard
 * Markdown link or image and the path of its destination, as written.
 */
type Piece = {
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

const pieceOf = (destinations: readonly string[]): fc.Arbitrary<Piece> =>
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
const destinationsIn = (paths: readonly string[], writer: string): string[] => [
  ...paths.flatMap((raw) => {
    const own = raw.slice(raw.lastIndexOf("/") + 1);
    const withoutMd = (text: string) => text.replace(/\.md$/, "");
    return [own, withoutMd(own), raw, withoutMd(raw), relativeTo(writer, withoutMd(raw))];
  }),
  "不存在",
  "b",
];

const scenario = vaultPaths.chain((paths) =>
  fc.record({
    paths: fc.constant(paths),
    moves: moveIn(paths),
    notes: fc.tuple(
      ...paths.map((writer) =>
        fc.array(pieceOf(destinationsIn(paths, writer)), { maxLength: 12 }),
      ),
    ),
  }),
);

const LINKS =
  /`[^`\n]*`|!?\[\[([^\]|#\n]*)([^\]\n]*\]\])|(!?\[[^\]\n]*\]\()(?:<([^>#\n]*)([^>\n]*>)|([^)\s#]*))([^)\n]*\))/g;

/** What each link of `text` outside code spans names its file by, as `Piece.link` has it. */
const linksIn = (text: string): Piece["link"][] =>
  [...text.matchAll(LINKS)].flatMap((found): Piece["link"][] => {
    if (found[1] !== undefined) return [{ syntax: "wiki", written: found[1] }];
    if (found[3] !== undefined) {
      return [{ syntax: "markdown", written: found[4] ?? found[6] ?? "" }];
    }
    return [];
  });

/** `text` with what each link names its file by taken out, `<` `>` kept. */
const withoutDestinations = (text: string): string =>
  text.replaceAll(
    LINKS,
    (found, _wiki, wikiRest, markdownOpen, _wrapped, wrappedRest, _plain, markdownRest) => {
      if (wikiRest !== undefined) return `${found.startsWith("!") ? "![[" : "[["}${wikiRest}`;
      if (markdownOpen !== undefined) {
        return `${markdownOpen}${wrappedRest === undefined ? "" : `<${wrappedRest}`}${markdownRest}`;
      }
      return found;
    },
  );

/** The file `link`, written in the note at `writer`, points to in `files`. */
const resolved = (
  files: VaultFiles,
  writer: NotePath,
  link: NonNullable<Piece["link"]>,
): NotePath | undefined =>
  link.syntax === "wiki"
    ? resolveLink(files, writer, link.written)
    : resolveMarkdownDestination(files, writer, link.written);

describe("rewriting links for any move", () => {
  test("every link that pointed to a file points to it where it moved; others stay as written; nothing else changes", () => {
    fc.assert(
      fc.property(scenario, ({ paths, moves: rawMoves, notes }) => {
        fc.pre(canMove(paths, rawMoves));
        const moves = new Map([...rawMoves].map(([from, to]) => [path(from), path(to)]));
        const before = vaultFilesOf(treeOf(paths));
        const after = filesAfterMoves(before, moves);
        const texts = paths.map((raw, index) => ({
          path: path(raw),
          pieces: notes[index] ?? [],
          text: (notes[index] ?? []).map((part) => part.text).join(""),
        }));
        const rewrites = new Map(
          rewriteLinks({ before, after, moves }, texts).map((rewrite) => [rewrite.path, rewrite]),
        );
        for (const note of texts) {
          const rewritten = rewrites.get(note.path)?.text ?? note.text;
          const now = linksIn(rewritten);
          const links = note.pieces.flatMap((part) => (part.link === undefined ? [] : [part.link]));
          expect(now.map((link) => link?.syntax)).toEqual(links.map((link) => link.syntax));
          const writerAfter = moves.get(note.path) ?? note.path;
          // A link that pointed to a file resolves to it where it moved; one that did not stays as written.
          const targets = links.map((link) => {
            const target = resolved(before, note.path, link);
            return target === undefined ? undefined : (moves.get(target) ?? target);
          });
          expect(
            now.map((link, index) =>
              targets[index] === undefined || link === undefined
                ? link?.written
                : resolved(after, writerAfter, link),
            ),
          ).toEqual(links.map((link, index) => targets[index] ?? link.written));
          const changes = links.some(
            (link, index) =>
              targets[index] !== undefined && resolved(after, writerAfter, link) !== targets[index],
          );
          expect(withoutDestinations(rewritten)).toBe(withoutDestinations(note.text));
          expect(rewrites.has(note.path)).toBe(changes);
        }
      }),
    );
  });
});
