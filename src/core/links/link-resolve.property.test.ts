import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { childPath } from "../vault/index.ts";
import { linkTextOf, resolveLink, vaultFilesOf } from "./index.ts";
import { treeOf } from "./testing.ts";

/** Pieces names are made of: full-width and half-width, cases, Chinese, spaces. */
const piece = fc.constantFrom("a", "A", "ａ", "b", "1", "１", "日", "記", " ", "é", "é");

const name = fc
  .array(piece, { minLength: 1, maxLength: 4 })
  .map((pieces) => pieces.join("").trim() || "x");

const fileName = fc
  .tuple(name, fc.constantFrom(".md", ".md", ".png"))
  .map(([base, extension]) => base + extension);

/**
 * The paths of a vault's files, up to two folders deep. No two differ only
 * in case: the file systems Obsidian vaults live on mostly cannot hold
 * both, and a link cannot tell them apart.
 */
const vaultPaths = fc.uniqueArray(
  fc
    .tuple(fc.array(name, { maxLength: 2 }), fileName)
    .map(([folders, file]) => [...folders, file].join("/")),
  { minLength: 1, maxLength: 20, selector: (path) => path.toLowerCase() },
);

describe("resolving a link, for any vault", () => {
  test("the link text written for a file resolves back to that file, from any note", () => {
    fc.assert(
      fc.property(
        vaultPaths.chain((paths) => fc.tuple(fc.constant(paths), fc.constantFrom(...paths))),
        ([paths, from]) => {
          const files = vaultFilesOf(treeOf(paths));
          const note = childPath(undefined, from);
          for (const { path } of files.targets) {
            expect(resolveLink(files, note, linkTextOf(files, path))).toBe(path);
          }
        },
      ),
    );
  });
});
