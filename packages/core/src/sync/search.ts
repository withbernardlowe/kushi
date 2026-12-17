// Searching the notes of a vault (搜尋): a case-insensitive substring match
// over every note's current text. Both the in-memory server and the real one
// find their candidate notes their own way, then run them through
// `searchNotes`, so the lines, the snippets and the order are the same.
import type { NotePath } from "../core/vault/index.ts";

/** A line of a note that holds the query: its number (from 1) and a snippet of it around the match. */
export type SearchMatch = { readonly line: number; readonly text: string };

/** A note that matched a search: how often the query occurs in it, and the first lines it is on. */
export type SearchHit = {
  readonly path: NotePath;
  readonly count: number;
  readonly matches: readonly SearchMatch[];
};

/** At most this many notes come back from a search, the ones with the most hits. */
export const MAX_SEARCH_HITS = 50;
/** At most this many lines come back for each note. */
export const MAX_MATCHES_PER_NOTE = 5;
/** Queries this many characters or longer can use a trigram index; shorter ones need a scan. */
export const TRIGRAM_LENGTH = 3;
/** How many UTF-16 units of a line a snippet keeps on each side of the match. */
const CONTEXT = 40;

/**
 * How many characters `text` has, as SQLite's trigram tokenizer counts them:
 * code points, not UTF-16 units.
 */
export const characterCount = (text: string): number => {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
};

/** Whether the UTF-16 unit at `at` is the second half of a surrogate pair, where no cut may go. */
const insidePair = (text: string, at: number): boolean => {
  const unit = text.charCodeAt(at);
  return unit >= 0xdc00 && unit <= 0xdfff;
};

/** The text of `line` around the match at `at` (UTF-16 units, `length` long), cut with "…" when long. */
const snippet = (line: string, at: number, length: number): string => {
  if (line.length <= 2 * CONTEXT + length) return line;
  let from = Math.max(0, at - CONTEXT);
  let to = Math.min(line.length, at + length + CONTEXT);
  if (insidePair(line, from)) from -= 1;
  if (insidePair(line, to)) to += 1;
  return `${from > 0 ? "…" : ""}${line.slice(from, to)}${to < line.length ? "…" : ""}`;
};

/** How many times `needle` occurs in `haystack`, not overlapping. */
const occurrences = (haystack: string, needle: string): number => {
  let count = 0;
  for (
    let at = haystack.indexOf(needle);
    at !== -1;
    at = haystack.indexOf(needle, at + needle.length)
  ) {
    count += 1;
  }
  return count;
};

/** The hit for one note, or undefined when the query is not in it. `needle` is the lowercased query. */
const hitIn = (path: NotePath, text: string, needle: string): SearchHit | undefined => {
  let count = 0;
  const matches: SearchMatch[] = [];
  text.split("\n").forEach((line, index) => {
    const lower = line.toLowerCase();
    const found = occurrences(lower, needle);
    if (found === 0) return;
    count += found;
    if (matches.length < MAX_MATCHES_PER_NOTE) {
      matches.push({
        line: index + 1,
        text: snippet(line, lower.indexOf(needle), needle.length),
      });
    }
  });
  return count === 0 ? undefined : { path, count, matches };
};

/**
 * The notes among `notes` whose text holds `query`, ignoring case, the most
 * hits first (then by path), at most `MAX_SEARCH_HITS` of them. A query that
 * spans lines matches nothing; an empty one matches nothing either.
 */
export const searchNotes = (
  notes: Iterable<{ readonly path: NotePath; readonly text: string }>,
  query: string,
): SearchHit[] => {
  const needle = query.toLowerCase();
  if (needle === "" || needle.includes("\n")) return [];
  const hits: SearchHit[] = [];
  for (const { path, text } of notes) {
    const hit = hitIn(path, text, needle);
    if (hit !== undefined) hits.push(hit);
  }
  return hits
    .toSorted((a, b) => b.count - a.count || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .slice(0, MAX_SEARCH_HITS);
};
