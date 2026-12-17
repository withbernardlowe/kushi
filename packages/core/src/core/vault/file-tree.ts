import type { VaultEntry } from "./vault.ts";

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
