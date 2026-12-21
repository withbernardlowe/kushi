import { type MatchRange, matchRangesOf, searchKey, searchTermsOf } from "../links/index.ts";
import { commandNames, type CommandName, commandTitle } from "./commands.ts";

/** A command the command palette lists, and which characters of its title hold what was typed. */
export type FoundCommand = {
  readonly command: CommandName;
  readonly titleMatches: readonly MatchRange[];
};

/**
 * The commands of `available` (those that can run now) whose titles match
 * `query`, by the rules the quick switcher matches notes' names by: each
 * term typed is somewhere in the title, whatever its width or case; titles
 * that start with a term first, then shorter titles, then the registry's
 * order. With nothing typed, all of them in the registry's order.
 */
export const findCommands = (
  available: readonly CommandName[],
  query: string,
): readonly FoundCommand[] => {
  const terms = searchTermsOf(query);
  const given = new Set(available);
  const listed = commandNames.filter((command) => given.has(command));
  if (terms.length === 0) return listed.map((command) => ({ command, titleMatches: [] }));
  return listed
    .flatMap((command, order) => {
      const title = commandTitle(command);
      const key = searchKey(title);
      const places = terms.map((term) => key.indexOf(term));
      if (places.includes(-1)) return [];
      const tier = places.includes(0) ? 0 : 1;
      return [{ command, title, tier, order }];
    })
    .toSorted((a, b) => a.tier - b.tier || a.title.length - b.title.length || a.order - b.order)
    .map(({ command, title }) => ({ command, titleMatches: matchRangesOf(title, terms) }));
};
