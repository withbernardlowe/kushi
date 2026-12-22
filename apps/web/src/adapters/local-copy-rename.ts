// What a rename or move in a Local Copy (本機副本) does to its folder once
// the server has made it: the file or folder moves here in one step, what
// the server leaves alone in it included (Excluded Paths, 排除路徑), the
// links the server rewrote are rewritten here the same way, and what the
// sync knows of the folder moves along. The next sync then finds both sides
// alike, and nothing to guess.
import {
  childPath,
  type FileVersion,
  folderOf,
  isNote,
  isWithin,
  nameOf,
  type NotePath,
  parseNotePath,
} from "@kushi/core/core/vault/index.ts";
import { type AsyncResult, fromPromise, gen } from "@kushi/core/lib/result/index.ts";
import { sha256Hex } from "@kushi/core/lib/sha256/index.ts";
import { decodeUtf8, encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import {
  type ContentHash,
  type ListEntry,
  LOCAL_STATE_FOLDER,
  type LocalFolder,
  redoRelinks,
  type Relink,
  type RewrittenNote,
} from "@kushi/core/sync/index.ts";
import type { HashCache } from "@kushi/core/sync/hash-cache.ts";
import type { LocalSyncState } from "@kushi/core/sync/local-state.ts";
import type { MovePlan } from "@kushi/core/editor/core/index.ts";
import { versionAt } from "./file-system-vault.ts";

/** The path in Unicode NFC, as the folder's listing and the sync state have it. */
export const nfc = (path: NotePath): NotePath => {
  const normal = parseNotePath(path.normalize("NFC"));
  return normal._tag === "Ok" ? normal.value : path;
};

/** Paths as `entries` spell them (the server may hold one in NFD), what is not in it under its folder's spelling. */
export const spelledAs = (entries: readonly ListEntry[]): ((path: NotePath) => NotePath) => {
  const spelled = new Map<string, NotePath>(entries.map((entry) => [nfc(entry.path), entry.path]));
  const spell = (path: NotePath): NotePath => {
    const known = spelled.get(nfc(path));
    if (known !== undefined) return known;
    const folder = folderOf(path);
    return folder === undefined ? path : childPath(spell(folder), nameOf(path));
  };
  return spell;
};

/** This computer refuses a file or folder by that name. */
export class CannotTakeName {
  readonly _tag = "CannotTakeName";
  constructor(
    readonly name: string,
    readonly cause: unknown,
  ) {}
}

/** A move in the folder, its paths in NFC. */
export type FolderMove = { readonly from: NotePath; readonly to: NotePath };

const along = (raw: string, { from, to }: FolderMove): string =>
  isWithin(raw, from) ? `${to}${raw.slice(from.length)}` : raw;

const keysAlong = <T>(record: Readonly<Record<string, T>>, move: FolderMove): Record<string, T> =>
  Object.fromEntries(Object.entries(record).map(([raw, value]) => [along(raw, move), value]));

/** The sync state once what is at `move.from` is at `move.to` on both sides. */
export const stateAfterMove = (state: LocalSyncState, move: FolderMove): LocalSyncState => ({
  ...state,
  base: {
    files: keysAlong(state.base.files, move),
    folders: state.base.folders.map((raw) => along(raw, move)),
  },
  modifiedAt: keysAlong(state.modifiedAt, move),
  unsentConflictCopies: Object.fromEntries(
    Object.entries(state.unsentConflictCopies).map(([copy, of]) => [
      along(copy, move),
      along(of, move),
    ]),
  ),
});

/** The hash cache once what is at `move.from` is at `move.to`. */
export const hashesAfterMove = (hashes: HashCache, move: FolderMove): HashCache =>
  new Map([...hashes].map(([raw, entry]) => [along(raw, move), entry]));

/**
 * Moves the file (`hash` given) or folder in the folder. A name changed only
 * in case goes by way of another: where case does not tell names apart, the
 * new one is taken by the file itself.
 */
export const moveInFolder = async (
  local: LocalFolder,
  { from, to }: FolderMove,
  hash: ContentHash | undefined,
): ReturnType<LocalFolder["rename"]> => {
  if (from.toLowerCase() !== to.toLowerCase()) return local.rename(from, to, hash);
  const aside = childPath(folderOf(from), `.kushi-${crypto.randomUUID()}`);
  const out = await local.rename(from, aside, hash);
  if (out._tag === "Err") return out;
  const moved = await local.rename(aside, to, hash);
  if (moved._tag === "Ok") return moved;
  // Failing to go back too, the file keeps the name in between, which the next sync sends as a new one.
  const back = await local.rename(aside, from, hash);
  return back._tag === "Err" ? back : moved;
};

/**
 * Whether this computer can have a file or folder named `name`: tried on an
 * empty file in the folder's own state, as only the browser knows which
 * names it and the system refuse.
 */
export const canHoldName = (
  folder: FileSystemDirectoryHandle,
  name: string,
): AsyncResult<void, CannotTakeName> =>
  gen(async function* () {
    const refused = (cause: unknown) => new CannotTakeName(name, cause);
    const tried = `name-${crypto.randomUUID()}`;
    const state = yield* await fromPromise(async () => {
      let at = folder;
      for (const segment of LOCAL_STATE_FOLDER.split("/")) {
        at = await at.getDirectoryHandle(segment, { create: true });
      }
      return at;
    }, refused);
    const made = await fromPromise(async () => {
      const inside = await state.getDirectoryHandle(tried, { create: true });
      await inside.getFileHandle(name, { create: true });
    }, refused);
    yield* await fromPromise(() => state.removeEntry(tried, { recursive: true }), refused);
    return yield* made;
  });

/** Where the note at `after`, its path once `plan` was made, was before. */
const pathBefore = (plan: MovePlan, after: NotePath): NotePath =>
  [...plan.moves].find(([, to]) => to === after)?.[0] ?? after;

/**
 * Rewrites in the folder the links the server rewrote (`rewritten`) for
 * `plan`, in each note still as the last sync left it (`base`). Gives the
 * hashes of those now as the server has them; one that is not is left to
 * the next sync.
 */
export const rewriteInFolder = async (
  local: LocalFolder,
  plan: MovePlan,
  rewritten: readonly RewrittenNote[],
  base: Readonly<Record<string, ContentHash>>,
): Promise<Record<string, ContentHash>> => {
  const done: Record<string, ContentHash> = {};
  for (const { path, hash } of rewritten) {
    const here = nfc(path);
    const read = await local.read(here);
    if (read._tag === "Err") continue;
    const before = base[here];
    const text = decodeUtf8(read.value);
    if (text._tag === "Err" || before === undefined || sha256Hex(read.value) !== before) continue;
    const relink = { plan, path: pathBefore(plan, path) };
    const content = encodeUtf8(redoRelinks([relink], text.value));
    if (sha256Hex(content) !== hash) continue;
    const written = await local.write(here, content, before);
    if (written._tag === "Ok") done[here] = hash;
  }
  return done;
};

/** What a rename left a note's file as, and what it did to the text since each version before it. */
type Renamed = {
  readonly hash: ContentHash;
  readonly since: ReadonlyMap<string, readonly Relink[]>;
  /** Which rename it was, counting up. */
  readonly turn: number;
};

/** How many renames are remembered: a note open for longer than that many, not saved, keeps both. */
const RENAMES_KEPT = 16;

/**
 * The notes renames changed under their editors: moved, which may give the
 * file another version, or their links rewritten. A save based on the
 * version before is no conflict: the renames' rewrites are made on its text.
 */
export type RenamedNotes = {
  /**
   * Remembers a rename: `plan`, the notes whose links the server rewrote
   * (`rewritten`), those now so in the folder (`rewrote`, by path in NFC),
   * and what each file was before it (`hashes`). A note the server rewrote
   * on another device's change is not remembered: a save would write over
   * that change.
   */
  readonly remember: (
    plan: MovePlan,
    rewritten: readonly RewrittenNote[],
    rewrote: Readonly<Record<string, ContentHash>>,
    hashes: HashCache,
  ) => void;
  /**
   * What the renames made of the note now at `path` since `version`: its
   * content's hash after the last, and their rewrites, oldest first;
   * undefined when none came since.
   */
  readonly since: (
    path: NotePath,
    version: FileVersion,
  ) => { readonly hash: ContentHash; readonly relinks: readonly Relink[] } | undefined;
};

export const createRenamedNotes = (): RenamedNotes => {
  const notes = new Map<string, Renamed>();
  let turn = 0;
  return {
    remember: (plan, rewritten, rewrote, hashes) => {
      turn += 1;
      const paths = rewritten.map(({ path }) => path);
      const changedThere = new Set(paths.filter((path) => rewrote[nfc(path)] === undefined));
      const before = new Map([...plan.moves].map(([from, to]) => [to, from]));
      const touched = new Set(
        [...paths, ...plan.moves.values()].filter(
          (path) => isNote(path) && !changedThere.has(path),
        ),
      );
      const next = [...touched].flatMap((after): [string, Renamed][] => {
        const path = before.get(after) ?? after;
        const was = hashes.get(nfc(path));
        if (was === undefined) return [];
        const relink: Relink = { plan, path };
        const earlier = notes.get(nfc(path));
        const since = new Map(
          [...(earlier?.hash === was.hash ? earlier.since : [])].map(
            ([token, relinks]): [string, readonly Relink[]] => [token, [...relinks, relink]],
          ),
        );
        since.set(versionAt(was.modified, was.size).token, [relink]);
        return [[nfc(after), { hash: rewrote[nfc(after)] ?? was.hash, since, turn }]];
      });
      for (const from of plan.moves.keys()) notes.delete(nfc(from));
      for (const [path, renamed] of notes) {
        if (renamed.turn <= turn - RENAMES_KEPT) notes.delete(path);
      }
      for (const [path, renamed] of next) notes.set(path, renamed);
    },
    since: (path, version) => {
      const renamed = notes.get(nfc(path));
      const relinks = renamed?.since.get(version.token);
      return renamed === undefined || relinks === undefined
        ? undefined
        : { hash: renamed.hash, relinks };
    },
  };
};
