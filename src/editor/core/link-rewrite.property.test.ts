import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { filesAfterMoves, resolveLink, vaultFilesOf } from "../../core/links/index.ts";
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

/** A piece of a note's text: plain text, a line break, a code span, or a link written as a name alone. */
type Piece = { readonly text: string; readonly destination?: string };

const pieceOf = (names: readonly string[]): fc.Arbitrary<Piece> =>
  fc.oneof(
    fc.constantFrom("看", " ", "a", "日記", "\n", "\r\n", "\n# ", "\n- ", "\n> ").map((text) => ({
      text,
    })),
    fc.constantFrom(...names).map((written) => ({ text: `\`[[${written}]]\`` })),
    fc
      .tuple(
        fc.constantFrom(...names),
        fc.constantFrom("[[", "![["),
        fc.constantFrom("", "#節", "#^abc", "|別名", "|300", "#節|別名"),
      )
      .map(([written, open, tail]) => ({
        text: `${open}${written}${tail}]]`,
        destination: written,
      })),
  );

/** The names links are written with: the vault's files', with and without `.md`, and some no file has. */
const namesIn = (paths: readonly string[]): string[] => [
  ...paths.flatMap((raw) => {
    const own = raw.slice(raw.lastIndexOf("/") + 1);
    return [own, own.replace(/\.md$/, "")];
  }),
  "不存在",
  "b",
];

const scenario = vaultPaths.chain((paths) =>
  fc.record({
    paths: fc.constant(paths),
    moves: moveIn(paths),
    notes: fc.array(fc.array(pieceOf(namesIn(paths)), { maxLength: 12 }), {
      minLength: paths.length,
      maxLength: paths.length,
    }),
  }),
);

/** What is written in each `[[ ]]` and `![[ ]]` of `text` outside code spans, before a `#` or `|`. */
const writtenIn = (text: string): string[] =>
  [...text.matchAll(/`[^`\n]*`|!?\[\[([^\]|#\n]*)[^\]\n]*\]\]/g)].flatMap((found) =>
    found[1] === undefined ? [] : [found[1]],
  );

/** `text` with what is written in each `[[ ]]` and `![[ ]]` taken out. */
const withoutDestinations = (text: string): string =>
  text.replaceAll(/`[^`\n]*`|(!?\[\[)[^\]|#\n]*([^\]\n]*\]\])/g, (found, open, rest) =>
    open === undefined ? found : `${open}${rest}`,
  );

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
          const written = writtenIn(rewritten);
          const destinations = note.pieces.flatMap((part) =>
            part.destination === undefined ? [] : [part.destination],
          );
          expect(written).toHaveLength(destinations.length);
          const writerAfter = moves.get(note.path) ?? note.path;
          // A link that pointed to a file resolves to it where it moved; one that did not stays as written.
          const targets = destinations.map((destination) => {
            const target = resolveLink(before, note.path, destination);
            return target === undefined ? undefined : (moves.get(target) ?? target);
          });
          expect(
            written.map((now, index) =>
              targets[index] === undefined ? now : resolveLink(after, writerAfter, now),
            ),
          ).toEqual(destinations.map((destination, index) => targets[index] ?? destination));
          const changes = destinations.some(
            (destination, index) =>
              targets[index] !== undefined &&
              resolveLink(after, writerAfter, destination) !== targets[index],
          );
          expect(withoutDestinations(rewritten)).toBe(withoutDestinations(note.text));
          expect(rewrites.has(note.path)).toBe(changes);
        }
      }),
    );
  });
});
