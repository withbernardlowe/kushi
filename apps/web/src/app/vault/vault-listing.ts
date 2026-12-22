import { createContext, useContext } from "react";
import { type VaultFiles, vaultFilesOf } from "@kushi/core/core/links/index.ts";
import {
  filesIn,
  type FileVersion,
  foldersIn,
  type NotePath,
  type Vault,
  type VaultEntry,
  type VaultFile,
  visibleTree,
} from "@kushi/core/core/vault/index.ts";
import { match, panic } from "@kushi/core/lib/result/index.ts";

/**
 * The open vault as last listed, shared by everything that needs to know
 * what files it holds: the note list, the file tree and the link
 * suggestions (ADR 0006).
 * It is listed when the vault opens, whenever Kushi adds a file or saves a
 * note only for the links a move rewrote, and whenever the person comes
 * back to Kushi; nothing else lists it, and reading it never reaches the
 * adapter.
 */
export type VaultListing = {
  /** The tree as the file tree shows it; undefined until the vault is first listed. */
  readonly tree: () => readonly VaultEntry[] | undefined;
  /** Every file, for the link suggestions; undefined until the vault is first listed. */
  readonly files: () => VaultFiles | undefined;
  /** Every file with when it was last modified and its version, for the note list; undefined until the vault is first listed. */
  readonly noteListFiles: () => readonly VaultFile[] | undefined;
  /** Every folder, those with no notes included, for the note list; undefined until the vault is first listed. */
  readonly folders: () => readonly NotePath[] | undefined;
  /** Whether the vault could not be listed, and never was yet: there is nothing to show until it is. */
  readonly failed: () => boolean;
  /** Calls `listener` each time a listing is done. Returns a function that unsubscribes. */
  readonly subscribe: (listener: () => void) => () => void;
  /**
   * Calls `listener` each time `noteListFiles`, `folders` or `failed` changes: a listing
   * is done, the first one failed, or Kushi wrote a note. Returns a function that unsubscribes.
   */
  readonly subscribeNoteListFiles: (listener: () => void) => () => void;
  /**
   * Kushi wrote the note at `path` at `at`, in milliseconds since the epoch, as `version`: those are its
   * modification time and version until a listing started later gives the
   * vault's own. Autosave writes every second or so while typing, so the
   * vault is not listed again for it.
   */
  readonly written: (path: NotePath, at: number, version: FileVersion) => void;
  /**
   * Lists the vault again: when it opens, when the person comes back, and
   * when Kushi itself added or put back a file. A listing that fails keeps
   * the last one; one that ends after a later listing has is dropped.
   * Never rejects.
   */
  readonly list: () => Promise<void>;
};

export const createVaultListing = (vault: Vault): VaultListing => {
  let listed:
    | {
        readonly tree: readonly VaultEntry[];
        readonly files: VaultFiles;
        readonly noteListFiles: readonly VaultFile[];
        readonly folders: readonly NotePath[];
      }
    | undefined;
  let failed = false;
  const listeners = new Set<() => void>();
  const noteListListeners = new Set<() => void>();
  let started = 0;
  let shown = 0;
  /** The notes Kushi wrote, each with when, its version, and the last listing started before it. */
  const writes = new Map<
    NotePath,
    { readonly at: number; readonly version: FileVersion; readonly during: number }
  >();
  /** `files` with the times and versions of the writes not listed yet. */
  const withWrites = (files: readonly VaultFile[]): readonly VaultFile[] =>
    files.map((file) => {
      const write = writes.get(file.path);
      return write === undefined ? file : { ...file, modifiedAt: write.at, version: write.version };
    });
  const list = async () => {
    started += 1;
    const listing = started;
    const result = await vault.listTree();
    if (listing < shown) return;
    match(result, {
      Ok: ({ value }) => {
        shown = listing;
        failed = false;
        for (const [path, { during }] of writes) if (during < listing) writes.delete(path);
        const tree = visibleTree(value);
        listed = {
          tree,
          files: vaultFilesOf(value),
          noteListFiles: withWrites(filesIn(tree)),
          folders: foldersIn(tree),
        };
        for (const listener of [...listeners, ...noteListListeners]) listener();
      },
      // Nothing to list now; the last listing stays, if there is one.
      Err: () => {
        if (listed !== undefined || failed) return;
        failed = true;
        for (const listener of noteListListeners) listener();
      },
    });
  };
  const addTo = (set: Set<() => void>) => (listener: () => void) => {
    set.add(listener);
    return () => set.delete(listener);
  };
  return {
    tree: () => listed?.tree,
    files: () => listed?.files,
    noteListFiles: () => listed?.noteListFiles,
    folders: () => listed?.folders,
    failed: () => failed,
    subscribe: addTo(listeners),
    subscribeNoteListFiles: addTo(noteListListeners),
    written: (path, at, version) => {
      writes.set(path, { at, version, during: started });
      if (listed === undefined) return;
      listed = { ...listed, noteListFiles: withWrites(listed.noteListFiles) };
      for (const listener of noteListListeners) listener();
    },
    list,
  };
};

/** The root route provides it along with the open vault. */
export const VaultListingContext = createContext<VaultListing | undefined>(undefined);

export const useVaultListing = (): VaultListing =>
  useContext(VaultListingContext) ?? panic("useVaultListing outside an open vault");
