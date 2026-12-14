/**
 * 最近打開的筆記 (Recent Notes): the notes of a vault opened last, the
 * latest first, for the quick switcher to list before anything is typed.
 * Every operation returns a new list and leaves the one given as it was.
 */
import { match } from "../../lib/result/index.ts";
import { isNote, isWithin, type NotePath, parseNotePath } from "../vault/index.ts";

/** Notes' paths, the one opened last first, each once, at most `RECENT_LIMIT`. */
export type RecentNotes = readonly NotePath[];

/** The most notes remembered as opened. */
export const RECENT_LIMIT = 50;

/** How many recent notes the quick switcher lists. */
export const RECENT_SHOWN = 8;

export const noRecentNotes: RecentNotes = [];

/** `paths` without repeats, each where it comes first, at most `RECENT_LIMIT`. */
const recentOf = (paths: Iterable<NotePath>): RecentNotes =>
  [...new Set(paths)].slice(0, RECENT_LIMIT);

/** The note at `path` was opened: it goes first, and is no longer where it was. */
export const openedNote = (recent: RecentNotes, path: NotePath): RecentNotes =>
  recentOf([path, ...recent]);

/**
 * Files moved or renamed, each from a path to another (a folder's move, every
 * file in it): their notes keep their places under their new paths.
 */
export const movedNotes = (
  recent: RecentNotes,
  moves: ReadonlyMap<NotePath, NotePath>,
): RecentNotes => recentOf(recent.map((path) => moves.get(path) ?? path));

/** The note or folder at `path` was deleted: its notes are no longer listed. */
export const removedNotes = (recent: RecentNotes, path: NotePath): RecentNotes =>
  recent.filter((other) => !isWithin(other, path));

/**
 * The vault was listed again: only the notes still in `listed` stay, so
 * those deleted or moved outside Kushi go.
 */
export const keptListed = (recent: RecentNotes, listed: ReadonlySet<NotePath>): RecentNotes =>
  recent.filter((path) => listed.has(path));

/**
 * What the quick switcher lists: the `RECENT_SHOWN` opened last, but not
 * `current`, the path of the note open now (none: undefined).
 */
export const recentToShow = (recent: RecentNotes, current: string | undefined): NotePath[] =>
  recent.filter((path) => path !== current).slice(0, RECENT_SHOWN);

/** A note's path from what was stored, or undefined when it is not one. */
const noteOf = (stored: unknown): NotePath | undefined =>
  typeof stored !== "string"
    ? undefined
    : match(parseNotePath(stored), {
        Ok: ({ value }) => (isNote(value) ? value : undefined),
        Err: () => undefined,
      });

/**
 * The recent notes stored as `stored` (parsed JSON). What is not a note's
 * path is left out; anything other than a list is no recent notes.
 */
export const parseRecentNotes = (stored: unknown): RecentNotes =>
  Array.isArray(stored)
    ? recentOf(stored.flatMap((item: unknown) => noteOf(item) ?? []))
    : noRecentNotes;
