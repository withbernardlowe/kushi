import type { NotePath } from "./note-path.ts";
import type { VaultEntry, VaultFile, VaultFolder } from "./vault.ts";

// `numeric` orders the numbers inside names by value: "2" before "10".
const collator = new Intl.Collator("zh-Hant", { numeric: true });

/** Natural order of names, the file tree's: numbers inside names by value. */
export const compareNames = (a: string, b: string): number => collator.compare(a, b);

const byKindThenName = (a: VaultEntry, b: VaultEntry): number =>
  a.kind === b.kind ? collator.compare(a.name, b.name) : a.kind === "folder" ? -1 : 1;

/**
 * The tree as the file tree shows it: folders before files, names in
 * natural order, at every level. Dot entries never get here: the vault
 * leaves them out (see `Vault.listTree`).
 */
export const visibleTree = (entries: readonly VaultEntry[]): readonly VaultEntry[] =>
  entries
    .map((entry) =>
      entry.kind === "folder" ? { ...entry, children: visibleTree(entry.children) } : entry,
    )
    .toSorted(byKindThenName);

/** The folder at `path` in `tree`; undefined when no folder is there. */
export const folderAt = (tree: readonly VaultEntry[], path: NotePath): VaultFolder | undefined => {
  for (const entry of tree) {
    if (entry.kind !== "folder") continue;
    if (entry.path === path) return entry;
    if (path.startsWith(`${entry.path}/`)) return folderAt(entry.children, path);
  }
  return undefined;
};

/** What is in the folder at `folder` of `tree` (the top when undefined); nothing when no folder is there. */
export const entriesIn = (
  tree: readonly VaultEntry[],
  folder: NotePath | undefined,
): readonly VaultEntry[] =>
  folder === undefined ? tree : (folderAt(tree, folder)?.children ?? []);

/** The path of every folder in `entries`, at every level, in the tree's order: each before the folders in it. */
export const foldersIn = (entries: readonly VaultEntry[]): readonly NotePath[] =>
  entries.flatMap((entry) =>
    entry.kind === "folder" ? [entry.path, ...foldersIn(entry.children)] : [],
  );

/** Every file in `entries`, at every level, in the tree's order. */
export const filesIn = (entries: readonly VaultEntry[]): readonly VaultFile[] =>
  entries.flatMap((entry) => (entry.kind === "folder" ? filesIn(entry.children) : [entry]));
