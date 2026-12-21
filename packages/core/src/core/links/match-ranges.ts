import { searchKey } from "./search-key.ts";

/** Where some characters of a text are, from `from` up to but not including `to`, in UTF-16 code units. */
export type MatchRange = { readonly from: number; readonly to: number };

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** No ranges: what a field holds when nothing in it matched. */
export const NO_RANGES: readonly MatchRange[] = [];

/**
 * The characters of `text` that hold `terms` (each already a match key),
 * each term where it first is, as ranges of `text` itself, not of its key:
 * a full-width letter, a letter of another case, or a letter written with
 * a combining mark is marked whole. Sorted, overlapping ranges joined.
 */
export const matchRangesOf = (text: string, terms: readonly string[]): readonly MatchRange[] => {
  if (terms.length === 0 || text === "") return NO_RANGES;
  // The key built one grapheme at a time, so each part of it maps back to the characters it came from.
  const keyStarts: number[] = [];
  const textStarts: number[] = [];
  let key = "";
  for (const { segment, index } of graphemes.segment(text)) {
    keyStarts.push(key.length);
    textStarts.push(index);
    key += searchKey(segment);
  }
  keyStarts.push(key.length);
  textStarts.push(text.length);
  /** The grapheme whose key holds the key's character at `at`. */
  const graphemeAt = (at: number): number => {
    let grapheme = 0;
    while ((keyStarts[grapheme + 1] ?? Number.POSITIVE_INFINITY) <= at) grapheme++;
    return grapheme;
  };
  const found = terms
    .flatMap((term): MatchRange[] => {
      const at = key.indexOf(term);
      if (at === -1 || term === "") return [];
      const first = graphemeAt(at);
      const last = graphemeAt(at + term.length - 1);
      return [{ from: textStarts[first] ?? 0, to: textStarts[last + 1] ?? text.length }];
    })
    .toSorted((a, b) => a.from - b.from || a.to - b.to);
  const joined: MatchRange[] = [];
  for (const range of found) {
    const previous = joined.at(-1);
    if (previous !== undefined && range.from < previous.to) {
      joined[joined.length - 1] = { from: previous.from, to: Math.max(previous.to, range.to) };
    } else {
      joined.push(range);
    }
  }
  return joined;
};

/** A run of a text, and whether it is one that matched. */
export type MarkedPiece = { readonly text: string; readonly matched: boolean };

/**
 * `text` from `start` up to `end`, cut where `ranges` (sorted, apart) start
 * and end, each run marked as matched or not: what a list shows bold.
 */
export const markedPieces = (
  text: string,
  ranges: readonly MatchRange[],
  start = 0,
  end = text.length,
): readonly MarkedPiece[] => {
  const pieces: MarkedPiece[] = [];
  let at = start;
  for (const range of ranges) {
    const from = Math.max(range.from, at);
    const to = Math.min(range.to, end);
    if (from >= to) continue;
    if (from > at) pieces.push({ text: text.slice(at, from), matched: false });
    pieces.push({ text: text.slice(from, to), matched: true });
    at = to;
  }
  if (at < end) pieces.push({ text: text.slice(at, end), matched: false });
  return pieces;
};
