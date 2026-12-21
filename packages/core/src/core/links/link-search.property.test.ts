import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { childPath, type VaultEntry } from "../vault/index.ts";
import { createLinkSearch, SUGGESTION_LIMIT, vaultFilesOf } from "./index.ts";

/** Pieces names and queries are made of: full-width and half-width, cases, Chinese, spaces, punctuation. */
const piece = fc.constantFrom(
  "a",
  "A",
  "ａ",
  "Ａ",
  "b",
  "1",
  "１",
  "日",
  "記",
  "日記",
  " ",
  "-",
  "・",
  "é",
  "é",
);

const text = (maxLength: number) => fc.array(piece, { maxLength }).map((pieces) => pieces.join(""));

const fileName = fc
  .tuple(text(5), fc.constantFrom(".md", ".md", ".jpeg"))
  .map(([base, extension]) => `${base.trim() || "x"}${extension}`);

/** A vault of a few folders and the files at its root and in them. */
const tree = fc
  .tuple(
    fc.uniqueArray(fileName, { maxLength: 15 }),
    fc.uniqueArray(
      fc.tuple(
        text(3).map((name) => name.trim() || "f"),
        fc.uniqueArray(fileName, { maxLength: 15 }),
      ),
      { maxLength: 3, selector: ([folder]) => folder },
    ),
  )
  .map(([rootFiles, folders]): VaultEntry[] => [
    ...rootFiles.map((name): VaultEntry => ({
      kind: "file",
      name,
      path: childPath(undefined, name),
    })),
    ...folders.map(([folder, names]): VaultEntry => {
      const path = childPath(undefined, folder);
      return {
        kind: "folder",
        name: folder,
        path,
        children: names.map((name) => ({ kind: "file", name, path: childPath(path, name) })),
      };
    }),
  ]);

/** What is typed after `[[`, one key at a time, sometimes with a key deleted. */
const typing = fc.array(fc.oneof(piece, fc.constant("⌫")), { maxLength: 12 }).map((keys) => {
  const queries: string[] = [];
  let query = "";
  for (const key of keys) {
    query = key === "⌫" ? query.slice(0, -1) : query + key;
    queries.push(query);
  }
  return queries;
});

const filesOf = (entries: readonly VaultEntry[]): string[] =>
  entries.flatMap((entry) => (entry.kind === "folder" ? filesOf(entry.children) : [entry.path]));

/** A text as searched: NFKC, without case, punctuation or whitespace. */
const fold = (raw: string) =>
  raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\s]/gu, "");

/** What is typed, split into terms at whitespace, each folded. */
const termsOf = (query: string): string[] =>
  query
    .normalize("NFKC")
    .toLowerCase()
    .split(/\s+/u)
    .map(fold)
    .filter((term) => term !== "");

describe("link suggestions, for any vault and any typing", () => {
  test("searching after each key gives what searching afresh gives", () => {
    fc.assert(
      fc.property(tree, typing, (entries, queries) => {
        const files = vaultFilesOf(entries);
        const typed = createLinkSearch(files);
        for (const query of queries) {
          expect(typed.search(query)).toEqual(createLinkSearch(files).search(query));
        }
      }),
    );
  });

  test("every suggestion holds every term in its name or its path, and none is missed", () => {
    fc.assert(
      fc.property(tree, text(6), (entries, query) => {
        const suggestions = createLinkSearch(vaultFilesOf(entries)).search(query);
        const terms = termsOf(query);
        const matching = filesOf(entries).filter((path) => {
          const where = fold(path.replace(/\.md$/u, ""));
          return terms.every((term) => where.includes(term));
        });
        expect(suggestions).toHaveLength(Math.min(matching.length, SUGGESTION_LIMIT));
        for (const { target, name } of suggestions) {
          const where = `${fold(name.text)}\n${fold(target.path)}`;
          for (const term of terms) expect(where).toContain(term);
        }
      }),
    );
  });

  test("a search of notes only lists every matching note, best first, and nothing else", () => {
    fc.assert(
      fc.property(tree, typing, (entries, queries) => {
        const files = vaultFilesOf(entries);
        const typed = createLinkSearch(files, { notesOnly: true });
        for (const query of queries) {
          const found = typed.search(query);
          expect(found).toEqual(createLinkSearch(files, { notesOnly: true }).search(query));
          const terms = termsOf(query);
          const matching = filesOf(entries).filter(
            (path) =>
              path.endsWith(".md") &&
              terms.every((term) => fold(path.replace(/\.md$/u, "")).includes(term)),
          );
          expect(found).toHaveLength(Math.min(matching.length, SUGGESTION_LIMIT));
          for (const { target } of found) expect(target.path).toMatch(/\.md$/u);
        }
      }),
    );
  });

  test("what is marked holds the terms, in the name and the folder as shown, and only them", () => {
    fc.assert(
      fc.property(tree, text(6), (entries, query) => {
        const terms = termsOf(query);
        for (const suggestion of createLinkSearch(vaultFilesOf(entries)).search(query)) {
          const { path } = suggestion.target;
          const fields = [
            [suggestion.name.text, suggestion.nameMatches] as const,
            [path.slice(0, Math.max(0, path.lastIndexOf("/"))), suggestion.folderMatches] as const,
          ];
          for (const [shown, ranges] of fields) {
            let end = 0;
            for (const { from, to } of ranges) {
              expect(from).toBeGreaterThanOrEqual(end);
              expect(to).toBeGreaterThan(from);
              expect(to).toBeLessThanOrEqual(shown.length);
              end = to;
              const marked = fold(shown.slice(from, to));
              expect(terms.some((term) => marked.includes(term))).toBe(true);
            }
            for (const term of terms.filter((each) => fold(shown).includes(each))) {
              expect(
                ranges.some(({ from, to }) => fold(shown.slice(from, to)).includes(term)),
              ).toBe(true);
            }
          }
        }
      }),
    );
  });
});
