import { matchKey } from "../vault/index.ts";

const UNSEARCHED = /[\p{P}\s]/gu;

/**
 * A name or path as searched: its match key without punctuation or
 * whitespace, so `20261212` finds `2026-12-12` and `mynote` finds
 * `my note`. Only for searching: whether two names are the same is still
 * decided by `matchKey`, so `20261212` and `2026-12-12` are two names.
 */
export const searchKey = (text: string): string => matchKey(text).replace(UNSEARCHED, "");

/** The terms of what is typed: split by whitespace, each a search key, none empty. */
export const searchTermsOf = (query: string): readonly string[] =>
  matchKey(query)
    .split(/\s+/u)
    .map(searchKey)
    .filter((term) => term !== "");
