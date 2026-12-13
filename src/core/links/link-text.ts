import { nameOf, type NotePath, withoutNoteExtension } from "../vault/index.ts";
import type { VaultFiles } from "./vault-files.ts";

/** Obsidian tells file names apart without regard to case. */
const nameKey = (path: NotePath): string => nameOf(path).toLowerCase();

const countsByVault = new WeakMap<VaultFiles, ReadonlyMap<string, number>>();

/** How many files of `files` have each name, counted once per listing. */
const nameCounts = (files: VaultFiles): ReadonlyMap<string, number> => {
  const known = countsByVault.get(files);
  if (known !== undefined) return known;
  const counts = new Map<string, number>();
  for (const { path } of files.targets) {
    const key = nameKey(path);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  countsByVault.set(files, counts);
  return counts;
};

/** Whether some other file of `files` has the same name as the file at `path`. */
export const sharesName = (files: VaultFiles, path: NotePath): boolean =>
  (nameCounts(files).get(nameKey(path)) ?? 0) > 1;

/**
 * What goes between `[[` and `]]` to link to the file at `path`, as
 * Obsidian writes it by default ("shortest path when possible"): the name
 * alone when no other file of `files` has it, otherwise the whole path from
 * the vault's root. A note is written without `.md`, other files with their
 * extension.
 */
export const linkTextOf = (files: VaultFiles, path: NotePath): string =>
  withoutNoteExtension(sharesName(files, path) ? path : nameOf(path));
