import { type LinkName, type LinkTarget, matchKey, type VaultFiles } from "./vault-files.ts";

/** One file the link suggestions list, and the name it is shown and matched by. */
export type LinkSuggestion = {
  readonly target: LinkTarget;
  readonly name: LinkName;
};

/** The most suggestions listed at once. */
export const SUGGESTION_LIMIT = 10;

/** Searches one listing of a vault's files for what is typed after `[[`. */
export type LinkSearch = {
  /** The files whose names match `query`, best first, at most `SUGGESTION_LIMIT`. */
  readonly search: (query: string) => readonly LinkSuggestion[];
};

/**
 * A search over `files`. How it finds matches is its own business: a linear
 * scan now, which can become an index without its callers changing.
 */
export const createLinkSearch = (files: VaultFiles): LinkSearch => ({
  search: (query) => {
    const key = matchKey(query);
    const found: LinkSuggestion[] = [];
    for (const target of files.targets) {
      const name = target.names.find((candidate) => candidate.key.includes(key));
      if (name === undefined) continue;
      found.push({ target, name });
      if (found.length === SUGGESTION_LIMIT) break;
    }
    return found;
  },
});
