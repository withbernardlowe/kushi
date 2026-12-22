/**
 * Which folders of a vault are open in the file tree, kept in localStorage
 * per vault so the tree looks the same the next time the vault is opened.
 * Without storage the tree still opens and closes; it is only not remembered.
 */
import { useParams } from "@tanstack/react-router";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  foldersAbove,
  movedAlong,
  type NotePath,
  parseNotePath,
  type Vault,
  type VaultEntry,
} from "@kushi/core/core/vault/index.ts";
import { match } from "@kushi/core/lib/result/index.ts";
import { readJsonSetting, writeSetting } from "../storage/local-settings.ts";
import { useVaultListing } from "./vault-listing.ts";

const storageKey = (vaultName: string) => `kushi-expanded-folders:${vaultName}`;

const isPathList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** The folders stored as open for the vault, or none (the first time: all closed). */
const loadExpandedFolders = (vaultName: string): ReadonlySet<string> => {
  const stored = readJsonSetting(storageKey(vaultName));
  return new Set(isPathList(stored) ? stored : []);
};

const storeExpandedFolders = (vaultName: string, folders: ReadonlySet<string>): void =>
  writeSetting(storageKey(vaultName), JSON.stringify([...folders]));

/** Whether `path` is listed anywhere in `entries`. */
const isListed = (entries: readonly VaultEntry[], path: NotePath): boolean =>
  entries.some(
    (entry) => entry.path === path || (entry.kind === "folder" && isListed(entry.children, path)),
  );

/** The path of every folder in `entries`, at every level. */
const folderPaths = (entries: readonly VaultEntry[]): NotePath[] =>
  entries.flatMap((entry) =>
    entry.kind === "folder" ? [entry.path, ...folderPaths(entry.children)] : [],
  );

/**
 * Forgets the open folders that are no longer in the vault (`there`):
 * moved or renamed outside Kushi, a folder is one gone and one added, and
 * the added one starts closed. When the open note's folders went, the note
 * is no longer revealed, so its folders open again once it is listed again.
 */
const forgetGoneFolders = (state: Opened, there: ReadonlySet<string>): Opened => {
  if ([...state.folders].every((path) => there.has(path))) return state;
  const revealedThere =
    state.revealed !== undefined && foldersAbove(state.revealed).every((path) => there.has(path));
  return {
    ...state,
    folders: new Set([...state.folders].filter((path) => there.has(path))),
    revealed: revealedThere ? state.revealed : undefined,
  };
};

/**
 * The open folders once the folder `from` is at `to`: it and the folders in
 * it stay open under their new paths.
 */
const movedFolders = (
  folders: ReadonlySet<string>,
  from: NotePath,
  to: NotePath,
): ReadonlySet<string> =>
  new Set(
    [...folders].map((path) =>
      match(parseNotePath(path), {
        Ok: ({ value }): string => movedAlong(value, from, to),
        Err: () => path,
      }),
    ),
  );

/** The folders open in a vault, and the note whose folders were last opened for it. */
type Opened = {
  readonly vault: Vault;
  readonly folders: ReadonlySet<string>;
  readonly revealed: NotePath | undefined;
  /** The listing whose gone folders were last forgotten. */
  readonly checked: readonly VaultEntry[] | undefined;
};

/** The folders open in the file tree, and what opens and closes them. */
export type ExpandedFolders = {
  readonly expanded: ReadonlySet<string>;
  /** Opens the folder at `path`, or closes it when open. */
  readonly toggle: (path: NotePath) => void;
  readonly expand: (paths: readonly NotePath[]) => void;
  /** The folder `from` moved to `to`: it and the folders in it stay open under their new paths. */
  readonly moved: (from: NotePath, to: NotePath) => void;
};

/**
 * The folders open in the file tree of `vault`, remembered for each vault.
 * Kept outside the tree, so they stay as they were while the note list
 * shows in its place (`treeShown` false), and a move or an import that ends
 * meanwhile still reaches them. A folder no longer in the vault as last
 * listed is forgotten. Opening a file, from the tree, the note list, an
 * address or the sync details, opens the folders above it, once: closing
 * one of them afterwards keeps it closed. While the tree does not show,
 * that waits until it does, for the file open then.
 */
export const useExpandedFolders = (vault: Vault, treeShown: boolean): ExpandedFolders => {
  const listing = useVaultListing();
  const listed = useSyncExternalStore(listing.subscribe, listing.tree);
  const { _splat: raw } = useParams({ strict: false });
  const current = match(parseNotePath(raw ?? ""), {
    Ok: ({ value }): NotePath | undefined => value,
    Err: () => undefined,
  });
  const [opened, setOpened] = useState<Opened>(() => ({
    vault,
    folders: loadExpandedFolders(vault.name),
    revealed: undefined,
    checked: undefined,
  }));
  if (opened.vault !== vault) {
    setOpened({
      vault,
      folders: loadExpandedFolders(vault.name),
      revealed: undefined,
      checked: undefined,
    });
  }
  // Each listing forgets the open folders no longer in the vault.
  if (listed !== undefined && listed !== opened.checked) {
    setOpened({ ...forgetGoneFolders(opened, new Set(folderPaths(listed))), checked: listed });
  }
  if (current !== undefined && current !== opened.revealed) {
    if (treeShown && isListed(listed ?? [], current)) {
      setOpened({
        ...opened,
        folders: new Set([...opened.folders, ...foldersAbove(current)]),
        revealed: current,
      });
    }
    // Another file was opened from the note list: coming back to the last one opens it anew.
    if (!treeShown && opened.revealed !== undefined) setOpened({ ...opened, revealed: undefined });
  }
  useEffect(() => {
    storeExpandedFolders(opened.vault.name, opened.folders);
  }, [opened.vault, opened.folders]);

  const change = (changed: (folders: ReadonlySet<string>) => ReadonlySet<string>) =>
    setOpened((state) => ({ ...state, folders: changed(state.folders) }));
  return {
    expanded: opened.folders,
    toggle: (path) =>
      change((folders) => {
        const next = new Set(folders);
        if (!next.delete(path)) next.add(path);
        return next;
      }),
    expand: (paths) => change((folders) => new Set([...folders, ...paths])),
    moved: (from, to) => change((folders) => movedFolders(folders, from, to)),
  };
};
