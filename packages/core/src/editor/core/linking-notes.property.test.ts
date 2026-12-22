import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { vaultFilesOf } from "../../core/links/index.ts";
import { treeOf } from "../../core/links/testing.ts";
import { childPath, type NotePath } from "../../core/vault/index.ts";
import { notesLinkingTo } from "./index.ts";
import { destinationsIn, foldersOf, pieceOf, resolved, vaultPaths } from "./link-testing.ts";

const path = (raw: string): NotePath => childPath(undefined, raw);

/** Files to delete from the vault of `paths`: any of them, or all of a folder's. */
const targetsIn = (paths: readonly string[]): fc.Arbitrary<readonly string[]> => {
  const some = fc.subarray([...paths]);
  const folders = foldersOf(paths);
  if (folders.length === 0) return some;
  const folder = fc
    .constantFrom(...folders)
    .map((from) => paths.filter((raw) => raw.startsWith(`${from}/`)));
  return fc.oneof(some, folder);
};

const scenario = vaultPaths.chain((paths) =>
  fc.record({
    paths: fc.constant(paths),
    targets: targetsIn(paths),
    notes: fc.tuple(
      ...paths.map((writer) => fc.array(pieceOf(destinationsIn(paths, writer)), { maxLength: 4 })),
    ),
  }),
);

describe("the notes linking to any files", () => {
  test("a note is listed if and only if one of its links resolves to one of the files and it is not one itself", () => {
    fc.assert(
      fc.property(scenario, ({ paths, targets: rawTargets, notes }) => {
        const files = vaultFilesOf(treeOf(paths));
        const targets = new Set(rawTargets.map(path));
        const written = paths.map((raw, index) => ({
          path: path(raw),
          pieces: notes[index] ?? [],
          text: (notes[index] ?? []).map((piece) => piece.text).join(""),
        }));
        const expected = written.filter(
          (note) =>
            !targets.has(note.path) &&
            note.pieces.some(({ link }) => {
              const target = link && resolved(files, note.path, link);
              return target !== undefined && targets.has(target);
            }),
        );
        expect(notesLinkingTo(files, written, targets)).toEqual(expected.map((note) => note.path));
      }),
    );
  });
});
