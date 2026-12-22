// The file list (檔案清單) a client keeps on its device: listed once, then
// brought up to date with the server's change log instead of listing again.
import { isWithin, movedAlong } from "../core/vault/index.ts";
import { unreachable } from "../lib/result/index.ts";
import type { ChangeEvent, ListEntry } from "./protocol.ts";

/** Applies one change to `entries`, the file list by path, in place. */
export const applyChange = (entries: Map<string, ListEntry>, change: ChangeEvent): void => {
  switch (change.type) {
    case "create":
      entries.set(change.entry.path, change.entry);
      return;
    case "write": {
      const { path, version, hash } = change;
      const before = entries.get(path);
      // A change without the time leaves the last one known.
      const modifiedAt =
        change.modifiedAt ?? (before?.kind === "file" ? before.modifiedAt : undefined);
      entries.set(path, {
        kind: "file",
        path,
        version,
        hash,
        ...(modifiedAt === undefined ? {} : { modifiedAt }),
      });
      return;
    }
    case "delete":
      entries.delete(change.path);
      return;
    case "moveFile":
    case "moveFolder": {
      const moving = [...entries.values()].filter((entry) => isWithin(entry.path, change.from));
      for (const entry of moving) entries.delete(entry.path);
      for (const entry of moving) {
        const path = movedAlong(entry.path, change.from, change.to);
        entries.set(path, { ...entry, path });
      }
      return;
    }
    default:
      unreachable(change);
  }
};

/** `entries` with `changes` applied, oldest first: the list as the server holds it after them. */
export const applyChanges = (
  entries: readonly ListEntry[],
  changes: readonly ChangeEvent[],
): ListEntry[] => {
  const byPath = new Map<string, ListEntry>(entries.map((entry) => [entry.path, entry]));
  for (const change of changes) applyChange(byPath, change);
  return [...byPath.values()];
};
