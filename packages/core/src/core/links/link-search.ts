import { folderOf, isNote } from "../vault/index.ts";
import { type MatchIndex, PATH_FIELD } from "./match-index.ts";
import { type MatchRange, matchRangesOf, NO_RANGES } from "./match-ranges.ts";
import { matchKey } from "../vault/index.ts";
import { searchTermsOf } from "./search-key.ts";
import { type LinkName, type LinkTarget, type VaultFiles } from "./vault-files.ts";

/**
 * One file the link suggestions list, the name it is shown and matched by,
 * and which of their characters hold what was typed.
 */
export type LinkSuggestion = {
  readonly target: LinkTarget;
  readonly name: LinkName;
  /** The characters of `name.text` that hold a term typed, each term where it is first. */
  readonly nameMatches: readonly MatchRange[];
  /**
   * The characters of the file's folder (its path up to the last `/`,
   * nothing at the vault's root) that hold a term typed, each term where it is first.
   */
  readonly folderMatches: readonly MatchRange[];
};

/** The most suggestions listed at once. */
export const SUGGESTION_LIMIT = 10;

/**
 * Searches one listing of a vault's files by name: for what is typed after
 * `[[`, and, notes only, in the quick switcher.
 */
export type LinkSearch = {
  /** The files whose names match `query`, best first, at most `SUGGESTION_LIMIT`. */
  readonly search: (query: string) => readonly LinkSuggestion[];
};

/**
 * How well a file matches, best first: its name starts with a term (and
 * holds the rest), its name holds every term, or some terms are only in
 * its folders.
 */
const Tier = { NameStart: 0, Name: 1, PathOnly: 2 } as const;
type Tier = (typeof Tier)[keyof typeof Tier];

/**
 * Where a match is listed, lowest first, as one number so the files that
 * match need no object each: its tier (from whether the matched name holds
 * every term, and whether it starts with one), then its name's length,
 * then its place in the listing, which is the natural order of file names
 * (with only file names to match by, the name's own natural order). Room
 * for 16 million files. The one place the ranking is decided: `narrow` and
 * `scan` only find which terms a name and its path hold.
 */
const scoreOf = (inName: boolean, starts: boolean, length: number, target: number): number => {
  const tier = !inName ? Tier.PathOnly : starts ? Tier.NameStart : Tier.Name;
  return (tier * 0x1_0000 + Math.min(length, 0xffff)) * 0x100_0000 + target;
};

/** The best of the matches offered: their files, and the name each matched by. */
type Best = {
  /** Offers the target at `target`, matched by its name at `name`; a lower score is better. */
  readonly offer: (score: number, target: number, name: number) => void;
  readonly list: () => readonly { readonly target: number; readonly name: number }[];
};

const bestOf = (): Best => {
  const best: { score: number; target: number; name: number }[] = [];
  return {
    offer: (score, target, name) => {
      if (best.length === SUGGESTION_LIMIT && score >= (best.at(-1)?.score ?? 0)) return;
      let index = best.length;
      while (index > 0 && score < (best[index - 1]?.score ?? 0)) index--;
      best.splice(index, 0, { score, target, name });
      if (best.length > SUGGESTION_LIMIT) best.pop();
    },
    list: () => best,
  };
};

/**
 * The score of `name`, the name at `target` of a file whose path searches as `pathSearchKey`, when
 * it or the path holds every one of `terms`; undefined when they do not.
 */
const nameScoreOf = (
  name: LinkName,
  pathSearchKey: string,
  terms: readonly string[],
  target: number,
): number | undefined => {
  let inName = true;
  let starts = false;
  for (const term of terms) {
    const at = name.searchKey.indexOf(term);
    if (at === 0) starts = true;
    if (at !== -1) continue;
    if (!pathSearchKey.includes(term)) return undefined;
    inName = false;
  }
  return scoreOf(inName, starts, name.text.length, target);
};

/**
 * Offers to `best` each of `candidates` that matches every one of `terms`,
 * checked one file at a time, and returns them.
 */
const narrow = (
  targets: readonly LinkTarget[],
  candidates: Iterable<number>,
  terms: readonly string[],
  best: Best,
  listed: Listed,
): number[] => {
  const matches: number[] = [];
  for (const index of candidates) {
    const target = targets[index];
    if (target === undefined || !listed(index)) continue;
    let score = Number.POSITIVE_INFINITY;
    let chosen = 0;
    target.names.forEach((name, nameIndex) => {
      const named = nameScoreOf(name, target.pathSearchKey, terms, index);
      if (named === undefined || named >= score) return;
      score = named;
      chosen = nameIndex;
    });
    if (score === Number.POSITIVE_INFINITY) continue;
    matches.push(index);
    best.offer(score, index, chosen);
  }
  return matches;
};

/** The most terms `scan` tells apart, one bit each. */
const SCAN_TERMS = 30;

/**
 * The same as `narrow` over every file, but searching the listing's index
 * once per term rather than each file's names one by one.
 */
const scan = (
  index: MatchIndex,
  terms: readonly string[],
  best: Best,
  listed: Listed,
): number[] => {
  const { text, fieldStarts, fieldTargets, fieldNames, targetFields, nameLengths } = index;
  const fields = fieldStarts.length;
  // Reused from scan to scan, so typing does not leave garbage the size of the vault.
  const { holds, starts } = index.scratch;
  holds.fill(0);
  starts.fill(0);
  /** The files that hold the first term: the only ones that can match. */
  const candidates: number[] = [];
  let lastCandidate = -1;
  terms.forEach((term, termIndex) => {
    const bit = 1 << termIndex;
    let field = 0;
    for (let at = text.indexOf(term); at !== -1; at = text.indexOf(term, at)) {
      while (field + 1 < fields && (fieldStarts[field + 1] ?? 0) <= at) field++;
      holds[field] = (holds[field] ?? 0) | bit;
      if (at === fieldStarts[field] && fieldNames[field] !== PATH_FIELD) starts[field] = 1;
      const target = fieldTargets[field] ?? 0;
      if (termIndex === 0 && target !== lastCandidate) {
        candidates.push(target);
        lastCandidate = target;
      }
      // The first place a field holds a term is all that counts: go on from the next field.
      at = fieldStarts[field + 1] ?? text.length;
    }
  });
  const all = (2 ** terms.length - 1) >>> 0;
  const matches: number[] = [];
  for (const target of candidates) {
    if (!listed(target)) continue;
    const first = targetFields[target] ?? 0;
    // A target's path is its last field.
    const path = (targetFields[target + 1] ?? 0) - 1;
    const inPath = holds[path] ?? 0;
    let score = Number.POSITIVE_INFINITY;
    let chosen = 0;
    for (let field = first; field < path; field++) {
      const inName = holds[field] ?? 0;
      if ((inName | inPath) >>> 0 !== all) continue;
      const named = scoreOf(
        inName >>> 0 === all,
        starts[field] === 1,
        nameLengths[field] ?? 0,
        target,
      );
      if (named >= score) continue;
      score = named;
      chosen = fieldNames[field] ?? 0;
    }
    if (score === Number.POSITIVE_INFINITY) continue;
    matches.push(target);
    best.offer(score, target, chosen);
  }
  return matches;
};

/** What a search found for a query, kept for the queries typed after it. */
type Searched = {
  readonly key: string;
  /** Every file that matched, in listing order; undefined when every file did. */
  readonly matches: readonly number[] | undefined;
  readonly suggestions: readonly LinkSuggestion[];
};

/** Whether the file at an index of the listing's targets is one the search lists. */
type Listed = (target: number) => boolean;

/** What a search lists: every file, or only notes (the quick switcher's). */
export type LinkSearchOptions = { readonly notesOnly?: boolean };

/** Up to how many earlier matches a longer query checks one by one rather than scanning. */
const NARROW_LIMIT = 2_000;

/**
 * A search over `files`. How it finds matches is its own business (ADR
 * 0006): a scan of every file, or, when the query is the last one with
 * more typed after it, of the files that matched the last one. It can
 * become a bigram index without its callers changing.
 */
export const createLinkSearch = (
  files: VaultFiles,
  options: LinkSearchOptions = {},
): LinkSearch => {
  const { targets } = files;
  const notes = options.notesOnly === true ? targets.map((target) => isNote(target.path)) : [];
  const listed: Listed =
    options.notesOnly === true ? (target) => notes[target] === true : () => true;
  /** The searches for the queries typed so far, each extending the one before. */
  const typed: Searched[] = [];

  // Only the few files listed are marked, so typing costs no more however big the vault.
  const suggestionsOf = (
    best: readonly { readonly target: number; readonly name: number }[],
    terms: readonly string[],
  ): LinkSuggestion[] =>
    best.flatMap(({ target, name }) => {
      const found = targets[target];
      const linkName = found?.names[name];
      if (found === undefined || linkName === undefined) return [];
      const folder = folderOf(found.path);
      return [
        {
          target: found,
          name: linkName,
          nameMatches: matchRangesOf(linkName.text, terms),
          folderMatches: folder === undefined ? NO_RANGES : matchRangesOf(folder, terms),
        },
      ];
    });

  const find = (key: string): Searched => {
    const terms = searchTermsOf(key);
    if (terms.length === 0) {
      const first: { target: number; name: number }[] = [];
      for (let target = 0; target < targets.length && first.length < SUGGESTION_LIMIT; target++) {
        if (listed(target)) first.push({ target, name: 0 });
      }
      return { key, matches: undefined, suggestions: suggestionsOf(first, terms) };
    }
    const earlier = typed.at(-1)?.matches;
    const best = bestOf();
    const matches =
      earlier !== undefined && earlier.length <= NARROW_LIMIT
        ? narrow(targets, earlier, terms, best, listed)
        : terms.length <= SCAN_TERMS
          ? scan(files.matchIndex, terms, best, listed)
          : narrow(targets, targets.keys(), terms, best, listed);
    return { key, matches, suggestions: suggestionsOf(best.list(), terms) };
  };

  return {
    search: (query) => {
      const key = matchKey(query);
      // Back to the last query this one extends (or the same one, after a key was deleted).
      while (typed.length > 0 && !key.startsWith(typed.at(-1)?.key ?? "")) typed.pop();
      const last = typed.at(-1);
      if (last?.key === key) return last.suggestions;
      const searched = find(key);
      typed.push(searched);
      return searched.suggestions;
    },
  };
};
