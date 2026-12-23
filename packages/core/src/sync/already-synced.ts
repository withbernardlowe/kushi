// Whether a change the server pushes is one the local folder has already:
// this device sent it, or another tab or the CLI, syncing the same folder,
// took it in. Told by content, against what both sides held after the last
// sync, so nobody has to remember which versions it wrote.
import { unreachable } from "../lib/result/index.ts";
import type { NotePath } from "../core/vault/index.ts";
import type { MirrorBase } from "./mirror.ts";
import type { ChangeEvent, ContentHash, ServerVault } from "./protocol.ts";

/**
 * Whether the folder whose last sync left `base` has `change` already.
 * False whenever that is not certain: a sync then compares both sides. It
 * is not for a path in `unsettled`, which the last sync left as it was:
 * the change may have settled why.
 *
 * A push may be late, the file changed and synced again since: when what it
 * says is not what the folder has, the server is asked what the file is now.
 */
export const alreadySynced = async (
  server: Pick<ServerVault, "read">,
  base: MirrorBase,
  unsettled: ReadonlySet<string>,
  change: ChangeEvent,
): Promise<boolean> => {
  /** Whether the folder has the file at `path` as pushed (`hash` undefined: gone), or as it is now. */
  const hasFile = async (path: NotePath, hash: ContentHash | undefined): Promise<boolean> => {
    const raw = path.normalize("NFC");
    if (unsettled.has(raw)) return false;
    const synced = base.files[raw];
    if (synced === hash) return true;
    const read = await server.read(path);
    if (read._tag === "Ok") return read.value.hash === synced;
    return read.error._tag === "FileNotFound" && synced === undefined;
  };
  const hasFolder = (path: NotePath): boolean => base.folders.includes(path.normalize("NFC"));

  switch (change.type) {
    case "write":
      return hasFile(change.path, change.hash);
    case "create":
      return change.entry.kind === "folder"
        ? hasFolder(change.entry.path)
        : hasFile(change.entry.path, change.entry.hash);
    case "delete":
      return !hasFolder(change.path) && hasFile(change.path, undefined);
    case "moveFile":
    case "moveFolder":
      return false;
    default:
      return unreachable(change);
  }
};

/**
 * How many files the folder whose last sync left `base` does not have as
 * `changes`, oldest first, leave them: a count to go by, not to act on, as
 * the server is not asked. Moves and folders are not counted.
 */
export const filesBehind = (base: MirrorBase, changes: readonly ChangeEvent[]): number => {
  const latest = new Map<string, ContentHash | undefined>();
  for (const change of changes) {
    if (change.type === "write") latest.set(change.path.normalize("NFC"), change.hash);
    else if (change.type === "delete") latest.set(change.path.normalize("NFC"), undefined);
    else if (change.type === "create" && change.entry.kind === "file") {
      latest.set(change.entry.path.normalize("NFC"), change.entry.hash);
    }
  }
  return [...latest].filter(([raw, hash]) => base.files[raw] !== hash).length;
};
