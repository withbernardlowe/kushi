import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { filesAfterMoves, vaultFilesOf } from "../../core/links/index.ts";
import { treeOf } from "../../core/links/testing.ts";
import { childPath, type NotePath } from "../../core/vault/index.ts";
import { rewriteLinks } from "./index.ts";
import {
  destinationsIn,
  filePath,
  foldersOf,
  name,
  type Piece,
  pieceOf,
  resolved,
  vaultPaths,
} from "./link-testing.ts";

const path = (raw: string): NotePath => childPath(undefined, raw);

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

const scenario = vaultPaths.chain((paths) =>
  fc.record({
    paths: fc.constant(paths),
    moves: moveIn(paths),
    notes: fc.tuple(
      ...paths.map((writer) => fc.array(pieceOf(destinationsIn(paths, writer)), { maxLength: 12 })),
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
