// What a Local Copy's folder holds, as one look at it sees: a look that sees
// it otherwise than the last sync left it has found a change made by another
// program. "As the last sync left it" is kept up to date one path at a time,
// so what is synced elsewhere (in another tab) is not taken for such a
// change, and another file changed meanwhile is not missed.
import { isInTrash } from "@kushi/core/core/vault/index.ts";
import {
  excludedPathsIn,
  IGNORE_FILE_PATH,
  type LocalFolder,
  type MirrorBase,
} from "@kushi/core/sync/index.ts";
import type { LocalSyncState } from "@kushi/core/sync/local-state.ts";

/**
 * Each path in the folder (NFC), but for a `.trash/` the rules exclude: a
 * file's content hash, or `FOLDER`.
 */
export type FolderSnapshot = ReadonlyMap<string, string>;

/** What a folder has for a hash: a value no hash can be. */
const FOLDER = "(a folder)";

/**
 * The folder as it is now; undefined when it cannot be listed. What the
 * rules exclude in `.trash/` is left out: a file Kushi deleted, here or in
 * another tab, is found there, and is no change to sync.
 */
export const snapshotOf = async (local: LocalFolder): Promise<FolderSnapshot | undefined> => {
  const listed = await local.list();
  if (listed._tag === "Err") return undefined;
  const ignore = listed.value.find((entry) => entry.path === IGNORE_FILE_PATH);
  const read = ignore === undefined ? undefined : await local.read(ignore.path);
  if (read?._tag === "Err") return undefined;
  const rules = excludedPathsIn(read?.value);
  return new Map(
    listed.value
      .filter(({ path, kind }) => !isInTrash(path) || !rules.isExcluded(path, kind))
      .map((entry) => [entry.path, entry.kind === "file" ? entry.hash : FOLDER]),
  );
};

/** What the sync state says is in the folder: the files and folders both sides hold. */
const snapshotOfBase = (base: MirrorBase): FolderSnapshot =>
  new Map([
    ...base.folders.map((path): [string, string] => [path, FOLDER]),
    ...Object.entries(base.files),
  ]);

/** The paths that `one` and `other` hold differently. */
const differing = (one: FolderSnapshot, other: FolderSnapshot): string[] =>
  [...new Set([...one.keys(), ...other.keys()])].filter(
    (path) => one.get(path) !== other.get(path),
  );

/** Whether `one` and `other` hold the same, but for what is at the paths in `except`. */
export const sameSnapshot = (
  one: FolderSnapshot | undefined,
  other: FolderSnapshot | undefined,
  except: ReadonlySet<string>,
): boolean =>
  one === other ||
  (one !== undefined &&
    other !== undefined &&
    differing(one, other).every((path) => except.has(path)));

/** What the last sync kept: what both sides held, and when each file was modified. */
type Synced = Pick<LocalSyncState, "base" | "modifiedAt">;

/** The files and folders synced otherwise in `after` than in `before`, if only with another time. */
export const syncedBetween = (before: Synced, after: Synced): string[] => {
  const paths = new Set(differing(snapshotOfBase(before.base), snapshotOfBase(after.base)));
  for (const [path, time] of Object.entries(after.modifiedAt)) {
    if (before.modifiedAt[path] !== time) paths.add(path);
  }
  return [...paths];
};

/** `snapshot` with each of `paths` as the sync that left `base` left it, and the rest as it was. */
export const withSynced = (
  snapshot: FolderSnapshot,
  base: MirrorBase,
  paths: readonly string[],
): FolderSnapshot => {
  const synced = snapshotOfBase(base);
  const next = new Map(snapshot);
  for (const path of paths) {
    const held = synced.get(path);
    if (held === undefined) next.delete(path);
    else next.set(path, held);
  }
  return next;
};

/**
 * The folder as a sync left it, listed `before` and `after` it, the sync
 * state going from `was` to `base`. A path that changed meanwhile, and not
 * by the sync (another program wrote it, or deleted a file too large to
 * sync, say), stays as it was before, so the next look finds it.
 */
export const leftBySync = (
  before: FolderSnapshot,
  after: FolderSnapshot,
  was: MirrorBase,
  base: MirrorBase,
): FolderSnapshot => {
  const syncedBefore = snapshotOfBase(was);
  const synced = snapshotOfBase(base);
  const bySync = differing(before, after).filter(
    (path) => after.get(path) === synced.get(path) && (after.has(path) || syncedBefore.has(path)),
  );
  return withSynced(before, base, bySync);
};
