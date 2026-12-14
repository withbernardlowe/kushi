import { nameOf, type NotePath } from "./note-path.ts";
import type { VaultEntry } from "./vault.ts";

/** A folder an entry can be moved to (搬移到…). */
export type MoveDestination = {
  /** The folder's path; undefined for the vault's root. */
  readonly folder: NotePath | undefined;
  /** Whether the entry is in this folder now: moving it there changes nothing. */
  readonly here: boolean;
  /**
   * The name of what already has the entry's name in this folder, letters
   * in any case, which a move there would write over; undefined if nothing.
   */
  readonly taken: string | undefined;
};

const takenIn = (
  children: readonly VaultEntry[],
  moving: NotePath,
  name: string,
): string | undefined =>
  children.find((child) => child.path !== moving && child.name.toLowerCase() === name)?.name;

/**
 * Every folder of the vault `entries` that the entry at `moving` (a file or
 * a folder) can be moved to: the root first, then each folder before the
 * folders in it, in the tree's order. A folder is never listed as a place
 * for itself or anything under it.
 */
export const moveDestinations = (
  entries: readonly VaultEntry[],
  moving: NotePath,
): MoveDestination[] => {
  const name = nameOf(moving).toLowerCase();
  const inside = (folder: NotePath) => folder === moving || folder.startsWith(`${moving}/`);
  const destination = (
    folder: NotePath | undefined,
    children: readonly VaultEntry[],
  ): MoveDestination => ({
    folder,
    here: children.some((child) => child.path === moving),
    taken: takenIn(children, moving, name),
  });
  const below = (children: readonly VaultEntry[]): MoveDestination[] =>
    children.flatMap((entry) =>
      entry.kind === "folder" && !inside(entry.path)
        ? [destination(entry.path, entry.children), ...below(entry.children)]
        : [],
    );
  return [destination(undefined, entries), ...below(entries)];
};
