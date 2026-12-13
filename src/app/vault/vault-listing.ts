import { createContext, useContext } from "react";
import { type VaultFiles, vaultFilesOf } from "../../core/links/index.ts";
import { type Vault, type VaultEntry, visibleTree } from "../../core/vault/index.ts";
import { match, panic } from "../../lib/result/index.ts";

/**
 * The open vault as last listed, shared by everything that needs to know
 * what files it holds: the file tree and the link suggestions (ADR 0006).
 * It is listed when the vault opens, whenever Kushi adds a file, and
 * whenever the person comes back to Kushi; nothing else lists it, and
 * reading it never reaches the adapter.
 */
export type VaultListing = {
  /** The tree as the file tree shows it; undefined until the vault is first listed. */
  readonly tree: () => readonly VaultEntry[] | undefined;
  /** Every file, for the link suggestions; undefined until the vault is first listed. */
  readonly files: () => VaultFiles | undefined;
  /** Calls `listener` each time a listing is done. Returns a function that unsubscribes. */
  readonly subscribe: (listener: () => void) => () => void;
  /**
   * Lists the vault again. A listing that fails keeps the last one; one that
   * ends after a later listing has is dropped. Never rejects.
   */
  readonly list: () => Promise<void>;
  /** Lists the vault again, for when Kushi itself added a file (a conflict copy). */
  readonly relist: () => void;
};

export const createVaultListing = (vault: Vault): VaultListing => {
  let listed: { readonly tree: readonly VaultEntry[]; readonly files: VaultFiles } | undefined;
  const listeners = new Set<() => void>();
  let started = 0;
  let shown = 0;
  const list = async () => {
    started += 1;
    const listing = started;
    const result = await vault.listTree();
    if (listing < shown) return;
    match(result, {
      Ok: ({ value }) => {
        shown = listing;
        listed = { tree: visibleTree(value), files: vaultFilesOf(value) };
        for (const listener of listeners) listener();
      },
      // Nothing to list now; the last listing stays.
      Err: () => undefined,
    });
  };
  return {
    tree: () => listed?.tree,
    files: () => listed?.files,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    list,
    relist: () => void list(),
  };
};

/** The root route provides it along with the open vault. */
export const VaultListingContext = createContext<VaultListing | undefined>(undefined);

export const useVaultListing = (): VaultListing =>
  useContext(VaultListingContext) ?? panic("useVaultListing outside an open vault");
