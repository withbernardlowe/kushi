/** Reading every note of a vault, for what needs the links of all of them. */
import { type FileVersion, type NotePath, type Vault } from "@kushi/core/core/vault/index.ts";

/** How many notes are read at once: about 1.4 s for a vault of 4,000 notes (docs/research/2026-12-vault-file-discovery.md). */
const READS_AT_ONCE = 16;

/** A note as read: its path then, its text and the version read. */
export type ReadNote = {
  readonly path: NotePath;
  readonly text: string;
  readonly version: FileVersion;
};

/** The notes of a vault as read. */
type ReadNotes = {
  readonly notes: readonly ReadNote[];
  /** The notes that could not be read for a reason that may hold links (access lost). */
  readonly unread: readonly NotePath[];
};

/**
 * Reads every note of `paths`, `READS_AT_ONCE` at a time, calling
 * `onRead` with how many are read so far. A note gone meanwhile has no
 * links left, and one that is not UTF-8 is not a note Kushi can open or
 * write: both are left out. One the vault could not read (access lost) is
 * listed as unread, so the caller can say its links were not looked at.
 * Once `signal` aborts no other read starts, and what was read is given.
 */
export const readNotes = async (
  vault: Vault,
  paths: readonly NotePath[],
  {
    onRead,
    signal,
  }: { readonly onRead?: (read: number) => void; readonly signal?: AbortSignal } = {},
): Promise<ReadNotes> => {
  const notes: ReadNote[] = [];
  const unread: NotePath[] = [];
  let next = 0;
  let read = 0;
  const stopped = () => signal?.aborted === true;
  const reader = async () => {
    while (next < paths.length && !stopped()) {
      const path = paths[next];
      next += 1;
      if (path === undefined) continue;
      const file = await vault.readNote(path);
      if (file._tag === "Ok") notes.push({ path, ...file.value });
      else if (file.error._tag === "VaultAccessFailed") unread.push(path);
      read += 1;
      onRead?.(read);
    }
  };
  await Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, paths.length) }, reader));
  return { notes, unread };
};
