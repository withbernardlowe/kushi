// The full mirror (鏡像): keeps a local folder holding every file of a vault
// on a Kushi server, in both directions. The app's Local Copy (本機副本) uses
// it; a Dropbox adapter will too. Each sync compares three lists: the local
// folder, the server, and the base, what both sides held after the last sync.
// A side that differs from the base changed; when both changed, the server's
// version stays at the path and the local one goes to a conflict copy
// (衝突副本), so no change is lost. A file that can be merged (`mergerFor`: the
// tasks file, 任務庫) is merged onto both sides instead.
import { type AsyncResult, err, gen, ok, panic, type Result } from "../lib/result/index.ts";
import { sha256Hex } from "../lib/sha256/index.ts";
import { decodeUtf8, encodeUtf8 } from "../lib/utf8/index.ts";
import { conflictCopyName, isConflictCopyName } from "../core/saving/index.ts";
import { type Merger, mergerFor } from "../core/tasks/index.ts";
import {
  type AlreadyExists,
  childPath,
  type FileNotFound,
  folderOf,
  isNote,
  nameOf,
  type NotePath,
  parseNotePath,
  splitExtension,
} from "../core/vault/index.ts";
import { type ExcludedPaths, excludedPathsIn, IGNORE_FILE_PATH } from "./excluded-paths.ts";
import { exceededLimit, SIZE_LIMITS, type SizeLimits } from "./limits.ts";
import type { LocalFolder, LocalFolderFailed } from "./local-folder.ts";
import {
  NO_REPORT_STATE,
  type ReportedUnsynced,
  reportOf,
  type ReportState,
  sendReports,
} from "./reports.ts";
import { noSyncRun, type SyncRun } from "./sync-log.ts";
import { forgetSent, noSentChanges, notingSent, type SentChanges } from "./sent-changes.ts";
import {
  type ContentHash,
  type ListEntry,
  type Report,
  type ReportEvent,
  type RequestError,
  type ResolvedHow,
  type ServerVault,
  type ServerVersion,
  type TooLarge,
  type UnsyncedReason,
  type VersionConflict,
  type Written,
} from "./protocol.ts";

/** What both sides held after the last sync: each file's hash, and the folders. */
export type MirrorBase = {
  readonly files: Readonly<Record<string, ContentHash>>;
  readonly folders: readonly string[];
};

/** The base before the first sync: nothing in common yet. */
export const EMPTY_MIRROR_BASE: MirrorBase = { files: {}, folders: [] };

/** Why a path was left as it was this time; nothing is deleted because of it. */
export type SkipReason =
  /** This device cannot hold a file by that name. */
  | "cannotHold"
  /** On a case-insensitive file system, another file has the same name but for case. */
  | "caseClash"
  /** A file on one side and a folder on the other. */
  | "kindClash"
  /** The file changed again while syncing; the next sync picks it up. */
  | "changedDuringSync";

export type SkippedPath = {
  readonly path: string;
  readonly reason: SkipReason;
  readonly detail?: string;
};

/** Why a file did not sync this time: see `UnsyncedReason` in the protocol. */
export type { UnsyncedReason };

/** A file that did not sync (沒同步的檔案), and why. */
export type UnsyncedFile = { readonly path: string; readonly reason: UnsyncedReason };

/**
 * Conflict copies (衝突副本) not on the server yet, each copy's path with the
 * path of the file it copies: kept with the folder's sync state, so the
 * sync that sends one, however much later, marks it as one.
 */
export type UnsentConflictCopies = Readonly<Record<string, string>>;

/**
 * When each file was last modified (修改時間), in milliseconds since the
 * epoch, as the server has it: a file in the folder has the time the sync
 * wrote it. A file the server gives no time for is left out.
 */
export type ModificationTimes = Readonly<Record<string, number>>;

/** A file or folder that moved from one path to another. */
export type MovedPath = { readonly from: string; readonly to: string };

/** A file as the server has it, its path in the server's own spelling. */
export type ServerFile = {
  readonly path: NotePath;
  readonly version: ServerVersion;
  readonly hash: ContentHash;
};

/**
 * The files whose version on the server is known, by path (NFC). Kept in
 * memory only, for `syncFiles`. An entry may be out of date, but its hash is
 * always that of its version.
 */
export type KnownFiles = ReadonlyMap<string, ServerFile>;

/** What a sync did, and the base to give the next one. */
export type MirrorReport = {
  readonly base: MirrorBase;
  /** Where the server's change log was when the sync looked; for polling. */
  readonly cursor: string;
  readonly uploaded: readonly string[];
  readonly downloaded: readonly string[];
  readonly deletedOnServer: readonly string[];
  readonly deletedLocally: readonly string[];
  /** Renames made here, sent to the server as moves so the files keep their history. */
  readonly movedOnServer: readonly MovedPath[];
  /** Folders renamed on the server, renamed here in one step. */
  readonly movedLocally: readonly MovedPath[];
  readonly conflictCopies: readonly string[];
  readonly skipped: readonly SkippedPath[];
  /**
   * Files that did not sync (沒同步的檔案), by path: too large for the
   * server, or the server failed on them. The rest synced all the same.
   */
  readonly unsynced: readonly UnsyncedFile[];
  /** What is reported now, to give the next sync. */
  readonly reports: ReportState;
  /** The conflict copies still to send marked as such, to give the next sync. */
  readonly unsentConflictCopies: UnsentConflictCopies;
  /** When each file of `base` was last modified, as the server has it. */
  readonly modifiedAt: ModificationTimes;
  /** Each file of `base` as the server has it. */
  readonly known: KnownFiles;
};

export type MirrorOptions = {
  readonly local: LocalFolder;
  readonly remote: ServerVault;
  readonly base: MirrorBase;
  /** The time a conflict copy is named after. */
  readonly now: () => Date;
  /**
   * Told how many of the `total` files that differ between the two sides
   * this sync has gone through, from 0; the files alike on both are not counted.
   */
  readonly onProgress?: (done: number, total: number) => void;
  /** The size limits a file is held to before it is sent; every deployment's by default. */
  readonly limits?: SizeLimits;
  /**
   * What the last sync reported (回報), `NO_REPORT_STATE` by default. A
   * file left unsynced is reported when it starts to be, and again when it
   * no longer is, never in between.
   */
  readonly reports?: ReportState;
  /** The local folder's name, which a report of a file left in it tells. */
  readonly folderName?: string;
  /**
   * Local files to send as conflict copies when they first go to the
   * server, as the last sync left them, or a conflict copy made in the
   * folder since (none by default).
   */
  readonly unsentConflictCopies?: UnsentConflictCopies;
  /**
   * What earlier syncs sent and `base` does not hold (none by default), so
   * it is not taken for another device's change. This sync adds what it
   * sends; once its report is kept, the caller drops what that holds
   * (`settleSent`).
   */
  readonly sent?: SentChanges;
  /** Told how the sync goes, for the Diagnostic Log. The caller started it, and ends it. */
  readonly run?: SyncRun;
};

/** What stops a sync: the server or the local folder cannot be used at all. */
export type MirrorError = RequestError | LocalFolderFailed;

const FATAL: ReadonlySet<string> = new Set([
  "Unauthenticated",
  "Forbidden",
  "IncompatibleApiVersion",
  "ServerUnreachable",
  // Stops what it was part of; in the file by file sync, only that file.
  "ServerFailed",
  "LocalFolderFailed",
]);

type Tagged = { readonly _tag: string };

const isFatal = <E extends Tagged>(error: E): error is Extract<E, MirrorError> =>
  FATAL.has(error._tag);

const isSoft = <E extends Tagged>(error: E): error is Exclude<E, MirrorError> =>
  !FATAL.has(error._tag);

/**
 * Splits a result's errors: Err with what stops the sync, Ok with the result
 * where only what skips one path is left.
 */
const soft = <T, E extends Tagged>(
  result: Result<T, E>,
): Result<Result<T, Exclude<E, MirrorError>>, Extract<E, MirrorError>> => {
  if (result._tag === "Ok") return ok(result);
  const error = result.error;
  if (isFatal(error)) return err(error);
  if (isSoft(error)) return ok(err(error));
  return panic(`${error._tag} is neither fatal nor soft`);
};

/**
 * How many times one sync merges a file that keeps changing meanwhile; the
 * next sync goes on from there.
 */
const MERGE_TRIES = 3;

/** Compares paths by code point, so the order is the same everywhere. */
export const byPath = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Unicode NFC, so the same name in NFD (as macOS may give it) is the same path. */
export const nfc = (path: string): string => path.normalize("NFC");

export const toPath = (raw: string): NotePath | undefined => {
  const parsed = parseNotePath(raw);
  return parsed._tag === "Ok" ? parsed.value : undefined;
};

/** The path of a conflict copy of the file at `path`, beside it, at a path not in `taken`. */
export const conflictCopyPath = (
  path: NotePath,
  at: Date,
  taken: ReadonlySet<string>,
): NotePath => {
  const folder = folderOf(path);
  const name = nameOf(path);
  const prefix = folder === undefined ? "" : `${folder}/`;
  const namesBeside = new Set(
    [...taken]
      .filter((other) => other.startsWith(prefix) && !other.slice(prefix.length).includes("/"))
      .map((other) => other.slice(prefix.length)),
  );
  if (isNote(name)) return childPath(folder, conflictCopyName(name, at, namesBeside));
  // An attachment keeps its own extension: name it as a note, then swap.
  const [stem, extension] = splitExtension(name);
  const asNote = new Set(
    [...namesBeside]
      .filter((n) => n.endsWith(extension))
      .map((n) => `${n.slice(0, n.length - extension.length)}.md`),
  );
  const copy = conflictCopyName(`${stem}.md`, at, asNote);
  return childPath(folder, `${copy.slice(0, -".md".length)}${extension}`);
};

/** Whether `other` is a path `conflictCopyPath` gives a conflict copy of the file at `path`, whenever made. */
export const isConflictCopyPath = (other: NotePath, path: NotePath): boolean => {
  if (folderOf(other) !== folderOf(path)) return false;
  const name = nameOf(path);
  const otherName = nameOf(other);
  if (isNote(name)) return isConflictCopyName(otherName, name);
  const [stem, extension] = splitExtension(name);
  const [otherStem, otherExtension] = splitExtension(otherName);
  return otherExtension === extension && isConflictCopyName(`${otherStem}.md`, `${stem}.md`);
};

/** One side's files and folders, as the rename detection looks at them. */
type Side = {
  readonly hash: (raw: string) => ContentHash | undefined;
  readonly hasFolder: (raw: string) => boolean;
  readonly files: () => [string, ContentHash][];
  readonly folders: () => string[];
};

/** Which rules apply: the local `.kushi/ignore`, else the server's, else the defaults. */
const loadRules = async (
  local: LocalFolder,
  remote: ServerVault,
  hasLocal: boolean,
  remoteFile: ServerFile | undefined,
): AsyncResult<ExcludedPaths, MirrorError> => {
  const path = toPath(IGNORE_FILE_PATH);
  if (path === undefined) return ok(excludedPathsIn(undefined));
  const bytes = hasLocal
    ? await local.read(path)
    : remoteFile === undefined
      ? undefined
      : await remote
          .read(remoteFile.path)
          .then((read) => (read._tag === "Ok" ? ok(read.value.content) : read));
  if (bytes === undefined) return ok(excludedPathsIn(undefined));
  if (bytes._tag === "Err") {
    return isFatal(bytes.error) ? err(bytes.error) : ok(excludedPathsIn(undefined));
  }
  return ok(excludedPathsIn(bytes.value));
};

/** Syncs the local folder and the vault on the server once. */
export const syncMirror = async (
  options: MirrorOptions,
): AsyncResult<MirrorReport, MirrorError> => {
  const { now, run = noSyncRun } = options;
  const local = run.folder(options.local);
  const server = run.server(options.remote);
  const unkept = options.sent ?? noSentChanges();
  const remote = notingSent(server, unkept);
  const limits = options.limits ?? SIZE_LIMITS;

  run.step("listServer");
  const listing = await remote.list();
  if (listing._tag === "Err") return listing;
  run.step("listFolder");
  const localListing = await local.list();
  if (localListing._tag === "Err") return localListing;
  run.step("compare");

  // Every remote path in NFC, keeping the server's own spelling to send back.
  const remoteFiles = new Map<string, ServerFile>();
  const remoteFolders = new Map<string, NotePath>();
  for (const entry of listing.value.entries) {
    if (entry.kind === "file") remoteFiles.set(nfc(entry.path), entry);
    else remoteFolders.set(nfc(entry.path), entry.path);
  }
  const localFiles = new Map<string, ContentHash>();
  const localFolders = new Set<string>();
  for (const entry of localListing.value) {
    if (entry.kind === "file") localFiles.set(nfc(entry.path), entry.hash);
    else localFolders.add(nfc(entry.path));
  }

  const rules = await loadRules(
    local,
    remote,
    localFiles.has(IGNORE_FILE_PATH),
    remoteFiles.get(IGNORE_FILE_PATH),
  );
  if (rules._tag === "Err") return rules;
  const excluded = (path: string, kind: "file" | "folder") => rules.value.isExcluded(path, kind);

  const baseFiles = new Map(Object.entries(options.base.files));
  const nextFiles = new Map<string, ContentHash>();
  const uploaded: string[] = [];
  const downloaded: string[] = [];
  const deletedOnServer: string[] = [];
  const deletedLocally: string[] = [];
  const conflictCopies: string[] = [];
  const movedOnServer: MovedPath[] = [];
  const movedLocally: MovedPath[] = [];
  const skipped: SkippedPath[] = [];
  const unsynced: UnsyncedFile[] = [];
  /** The conflict copies to mark as such when they go to the server; those made by this sync too. */
  const unsentCopies = new Map(Object.entries(options.unsentConflictCopies ?? {}));
  /** The conflict copies this sync made locally. */
  const madeCopies = new Set<string>();

  /** Names in use, by folder, for picking conflict copy names. */
  const taken = new Set<string>([...localFiles.keys(), ...remoteFiles.keys()]);
  /** Local paths by lower case, to see case clashes on a case-insensitive file system. */
  const lowerCased = new Set<string>(
    [...localFiles.keys(), ...localFolders].map((path) => path.toLowerCase()),
  );

  const keepBase = (path: string) => {
    const hash = baseFiles.get(path);
    if (hash !== undefined) nextFiles.set(path, hash);
  };
  const skip = (path: string, reason: SkipReason, detail?: string) => {
    skipped.push(detail === undefined ? { path, reason } : { path, reason, detail });
    run.left(path, reason);
    keepBase(path);
  };
  const leaveUnsynced = (path: string, reason: UnsyncedReason) => {
    unsynced.push({ path, reason });
    run.left(path, reason._tag);
    keepBase(path);
  };

  /**
   * Sends `content` to `path` on the server: over `remoteFile`, only while it
   * is still that version, or as a new file when undefined. "left" when the
   * server takes no such file, noted as unsynced.
   */
  const send = (
    path: NotePath,
    content: Uint8Array<ArrayBuffer>,
    remoteFile: ServerFile | undefined,
  ): AsyncResult<Written | "changedThere" | "left", MirrorError> =>
    gen(async function* () {
      const size = content.byteLength;
      const limit = exceededLimit(path, content, limits);
      if (limit !== undefined) {
        leaveUnsynced(path, { _tag: "TooLarge", size, limit });
        return "left" as const;
      }
      const copyOf = unsentCopies.get(path);
      const conflictOf = copyOf === undefined ? undefined : toPath(copyOf);
      const response: Result<
        Written,
        AlreadyExists | VersionConflict | FileNotFound | TooLarge | RequestError
      > =
        remoteFile === undefined
          ? await remote.create(path, content, conflictOf === undefined ? {} : { conflictOf })
          : await remote.write(remoteFile.path, content, remoteFile.version);
      const sent = yield* soft(response);
      if (sent._tag === "Ok") return sent.value;
      const problem = sent.error;
      if (problem._tag !== "TooLarge") return "changedThere" as const;
      // The server's word on the limit is final.
      leaveUnsynced(path, { _tag: "TooLarge", size, limit: problem.limit });
      return "left" as const;
    });

  /** Sends the local file at `path` to the server. Ok(true) when it got there. */
  const upload = (
    path: NotePath,
    remoteFile: ServerFile | undefined,
  ): AsyncResult<boolean, MirrorError> =>
    gen(async function* () {
      const read = yield* soft(await local.read(path));
      if (read._tag === "Err") {
        skip(path, "changedDuringSync");
        return false;
      }
      const sent = yield* await send(path, read.value, remoteFile);
      if (sent === "changedThere") skip(path, "changedDuringSync");
      if (sent === "changedThere" || sent === "left") return false;
      nextFiles.set(path, sent.hash);
      uploaded.push(path);
      return true;
    });

  /** Writes the server's file over the local one, if that is still `expected`. */
  const download = async (
    path: NotePath,
    remoteFile: ServerFile,
    expected: ContentHash | undefined,
  ): AsyncResult<"done" | "localChanged" | "skipped", MirrorError> => {
    if (expected === undefined && !local.caseSensitive) {
      const lower = path.toLowerCase();
      if (lowerCased.has(lower)) {
        skip(path, "caseClash");
        return ok("skipped");
      }
      lowerCased.add(lower);
    }
    return gen(async function* () {
      const read = yield* soft(await remote.read(remoteFile.path));
      if (read._tag === "Err") {
        skip(path, "changedDuringSync");
        return "skipped" as const;
      }
      const file = read.value;
      const written = yield* soft(await local.write(path, file.content, expected));
      if (written._tag === "Err") {
        const problem = written.error;
        if (problem._tag === "LocalChanged") return "localChanged" as const;
        skip(path, "cannotHold", problem.reason);
        return "skipped" as const;
      }
      nextFiles.set(path, file.hash);
      downloaded.push(path);
      return "done" as const;
    });
  };

  /**
   * Both sides changed the file at `path`: the local version goes to a
   * conflict copy on both sides, and the server's takes the path.
   */
  const resolveConflict = (
    path: NotePath,
    remoteFile: ServerFile,
  ): AsyncResult<void, MirrorError> =>
    gen(async function* () {
      const read = yield* soft(await local.read(path));
      if (read._tag === "Err") {
        // The local file went away meanwhile: nothing local to keep.
        yield* await download(path, remoteFile, undefined);
        return;
      }
      const content = read.value;
      const hash = sha256Hex(content);
      const copy = conflictCopyPath(path, now(), taken);
      taken.add(copy);
      const keptLocally = yield* soft(await local.write(copy, content, undefined));
      if (keptLocally._tag === "Err") {
        skip(path, "changedDuringSync");
        return;
      }
      // Kept to mark until it is on the server: this sync may fail to send it.
      madeCopies.add(copy);
      unsentCopies.set(copy, path);
      const keptRemotely = yield* soft(await remote.create(copy, content, { conflictOf: path }));
      // Ok or not, the copy is local; the next sync sends it, marked, if it did not get there.
      if (keptRemotely._tag === "Ok") nextFiles.set(copy, keptRemotely.value.hash);
      conflictCopies.push(copy);
      run.conflictCopy();
      const fetched = yield* await download(path, remoteFile, hash);
      if (fetched === "localChanged") skip(path, "changedDuringSync");
    });

  /**
   * Both sides changed the file at `path`, which `merge` can merge: the
   * result goes to each side that lacks something of it. False when it cannot
   * be, one side being unreadable, say, and nothing was done.
   *
   * Either side may change again at any moment, so each is written only while
   * it is as it was read, else both are read and merged anew. The base takes
   * the result only once both sides hold it: until then both count as
   * changed, so a sync that stops halfway leaves the next one to merge again,
   * never to send one side over the other.
   */
  const mergeBoth = (
    path: NotePath,
    { path: there }: ServerFile,
    merge: Merger,
  ): AsyncResult<boolean, MirrorError> =>
    gen(async function* () {
      let sentBefore = false;
      for (let tries = 0; tries < MERGE_TRIES; tries += 1) {
        const ours = yield* soft(await local.read(path));
        const theirs = yield* soft(await remote.read(there));
        // Gone from one side meanwhile: the next sync knows what to do.
        if (ours._tag === "Err" || theirs._tag === "Err") break;
        const texts = [decodeUtf8(theirs.value.content), decodeUtf8(ours.value)] as const;
        if (texts[0]._tag === "Err" || texts[1]._tag === "Err") return false;
        const [theirText, ourText] = [texts[0].value, texts[1].value];
        const merged = merge(theirText, ourText);
        if (merged._tag === "Err") return false;

        let { hash } = theirs.value;
        const { version } = theirs.value;
        if (merged.value !== theirText) {
          const content = encodeUtf8(merged.value);
          const sent = yield* await send(path, content, { path: there, version, hash });
          if (sent === "changedThere") continue;
          if (sent === "left") return true;
          hash = sent.hash;
          if (!sentBefore) uploaded.push(path);
          sentBefore = true;
        }
        if (merged.value !== ourText) {
          const content = encodeUtf8(merged.value);
          const written = yield* soft(await local.write(path, content, sha256Hex(ours.value)));
          if (written._tag === "Err") {
            const problem = written.error;
            if (problem._tag === "LocalChanged") continue;
            skip(path, "cannotHold", problem.reason);
            return true;
          }
          downloaded.push(path);
        }
        nextFiles.set(path, hash);
        return true;
      }
      skip(path, "changedDuringSync");
      return true;
    });

  /** Both sides changed the file at `path`: merges it where it can be, else keeps both. */
  const settleBoth = (path: NotePath, remoteFile: ServerFile): AsyncResult<void, MirrorError> =>
    gen(async function* () {
      const merge = mergerFor(path);
      if (merge !== undefined && (yield* await mergeBoth(path, remoteFile, merge))) return;
      yield* await resolveConflict(path, remoteFile);
    });

  /** Records that the file at `from` is at `to` on the server now, as in the base. */
  const movedRemotely = (from: string, to: NotePath) => {
    const file = remoteFiles.get(from);
    const hash = baseFiles.get(from);
    if (file === undefined || hash === undefined) return;
    remoteFiles.delete(from);
    remoteFiles.set(to, { ...file, path: to });
    baseFiles.delete(from);
    baseFiles.set(to, hash);
  };

  // Folders renamed on one side: every file the folder held is in another
  // folder there, at the same place and with the same content, and nothing
  // in it changed on the other side. The other side renames the folder in
  // one step, rather than file by file.
  const baseFolders = new Set(options.base.folders);
  const inside = (folder: string, raw: string) => raw.startsWith(`${folder}/`);
  const along = (raw: string, from: string, to: string) => `${to}${raw.slice(from.length)}`;
  const localSide: Side = {
    hash: (raw) => localFiles.get(raw),
    hasFolder: (raw) => localFolders.has(raw),
    files: () => [...localFiles],
    folders: () => [...localFolders],
  };
  const remoteSide: Side = {
    hash: (raw) => remoteFiles.get(raw)?.hash,
    hasFolder: (raw) => remoteFolders.has(raw),
    files: () => [...remoteFiles].map(([raw, file]) => [raw, file.hash]),
    folders: () => [...remoteFolders.keys()],
  };
  /** Where the folder `from` was renamed to on `moved`, if it was, with nothing in it changed on `other`. */
  const folderRenamedTo = (from: string, moved: Side, other: Side): string | undefined => {
    if (moved.hasFolder(from) || !other.hasFolder(from) || excluded(from, "folder"))
      return undefined;
    const held = [...baseFiles].filter(([raw]) => inside(from, raw));
    const [first] = held;
    if (first === undefined) return undefined;
    const nothingNewOnOther =
      other
        .files()
        .every(([raw]) => !inside(from, raw) || baseFiles.has(raw) || excluded(raw, "file")) &&
      other
        .folders()
        .every((raw) => !inside(from, raw) || baseFolders.has(raw) || excluded(raw, "folder"));
    if (!nothingNewOnOther) return undefined;
    const renamedTo = (to: string) =>
      moved.hasFolder(to) &&
      !other.hasFolder(to) &&
      other.hash(to) === undefined &&
      !baseFolders.has(to) &&
      !baseFiles.has(to) &&
      !excluded(to, "folder") &&
      !inside(from, to) &&
      !inside(to, from) &&
      held.every(([raw, hash]) => {
        const at = along(raw, from, to);
        return other.hash(raw) === hash && moved.hash(at) === hash && !baseFiles.has(at);
      });
    const rest = first[0].slice(from.length);
    return moved
      .files()
      .filter(([raw, hash]) => hash === first[1] && raw.endsWith(rest) && raw.length > rest.length)
      .map(([raw]) => raw.slice(0, -rest.length))
      .toSorted(byPath)
      .find(renamedTo);
  };
  const byDepth = (a: string, b: string) =>
    a.split("/").length - b.split("/").length || byPath(a, b);

  run.step("move");
  for (const from of [...baseFolders].toSorted(byDepth)) {
    const to = folderRenamedTo(from, localSide, remoteSide);
    const remoteFolder = remoteFolders.get(from);
    const toAt = to === undefined ? undefined : toPath(to);
    if (to === undefined || toAt === undefined || remoteFolder === undefined) continue;
    const sent = soft(await remote.move(remoteFolder, toAt, { links: "keep" }));
    if (sent._tag === "Err") return sent;
    // Changed there meanwhile: left to the file by file sync below.
    if (sent.value._tag === "Err") continue;
    for (const raw of [...baseFiles.keys()]) {
      const at = toPath(along(raw, from, to));
      if (inside(from, raw) && at !== undefined) movedRemotely(raw, at);
    }
    for (const [raw, folder] of [...remoteFolders]) {
      if (raw !== from && !inside(from, raw)) continue;
      remoteFolders.delete(raw);
      remoteFolders.set(along(raw, from, to), toPath(along(raw, from, to)) ?? folder);
    }
    movedOnServer.push({ from, to });
  }

  for (const from of [...baseFolders].toSorted(byDepth)) {
    const to = folderRenamedTo(from, remoteSide, localSide);
    const fromAt = toPath(from);
    const toAt = to === undefined ? undefined : toPath(to);
    if (to === undefined || toAt === undefined || fromAt === undefined) continue;
    const renamed = soft(await local.rename(fromAt, toAt, undefined));
    if (renamed._tag === "Err") return renamed;
    if (renamed.value._tag === "Err") continue;
    for (const [raw, hash] of [...localFiles]) {
      if (!inside(from, raw)) continue;
      localFiles.delete(raw);
      localFiles.set(along(raw, from, to), hash);
      const inBase = baseFiles.get(raw);
      if (inBase === undefined) continue;
      baseFiles.delete(raw);
      baseFiles.set(along(raw, from, to), inBase);
    }
    for (const raw of [...localFolders]) {
      if (raw !== from && !inside(from, raw)) continue;
      localFolders.delete(raw);
      localFolders.add(along(raw, from, to));
    }
    movedLocally.push({ from, to });
  }

  // Renames made here: a file gone from its path, unchanged on the server,
  // and a new file with the same content. Sent as a move, the file keeps
  // its history; the links Obsidian rewrote go up as edits below. A file
  // whose content is now at an excluded path was moved there: to the sync,
  // a delete, never a rename.
  const inExcluded = new Set(
    [...localFiles].filter(([raw]) => excluded(raw, "file")).map(([, hash]) => hash),
  );
  const newHere = new Map<ContentHash, string[]>();
  for (const [raw, hash] of [...localFiles].toSorted(([a], [b]) => byPath(a, b))) {
    if (baseFiles.has(raw) || remoteFiles.has(raw) || remoteFolders.has(raw)) continue;
    if (excluded(raw, "file")) continue;
    newHere.set(hash, [...(newHere.get(hash) ?? []), raw]);
  }
  for (const [from, hash] of [...baseFiles].toSorted(([a], [b]) => byPath(a, b))) {
    if (localFiles.has(from) || localFolders.has(from) || excluded(from, "file")) continue;
    const remoteFile = remoteFiles.get(from);
    if (remoteFile?.hash !== hash || inExcluded.has(hash)) continue;
    const to = newHere.get(hash)?.shift();
    const toAt = to === undefined ? undefined : toPath(to);
    if (to === undefined || toAt === undefined) continue;
    const sent = soft(
      await remote.move(remoteFile.path, toAt, { links: "keep", expected: remoteFile.version }),
    );
    if (sent._tag === "Err") return sent;
    // Changed there meanwhile: left to the file by file sync below.
    if (sent.value._tag === "Err") continue;
    movedRemotely(from, toAt);
    movedOnServer.push({ from, to });
  }

  run.step("compare");
  const allFiles = new Set([...localFiles.keys(), ...remoteFiles.keys(), ...baseFiles.keys()]);
  /**
   * Whether the file at `raw` differs between the two sides, and is synced:
   * what the progress counts.
   */
  const differs = (raw: string): boolean =>
    localFiles.get(raw) !== remoteFiles.get(raw)?.hash &&
    toPath(raw) !== undefined &&
    !excluded(raw, "file");
  const total = [...allFiles].filter(differs).length;
  let done = 0;
  run.found(total, allFiles.size);
  options.onProgress?.(done, total);
  const DONE = ok(undefined);

  /** Brings the file at `raw` in line on both sides. */
  const syncFile = async (raw: string, path: NotePath): AsyncResult<void, MirrorError> => {
    const localHash = localFiles.get(raw);
    const remoteFile = remoteFiles.get(raw);
    const baseHash = baseFiles.get(raw);

    if (localHash === remoteFile?.hash) {
      if (localHash !== undefined) nextFiles.set(raw, localHash);
      return DONE;
    }
    if (
      (localHash === undefined && localFolders.has(raw)) ||
      (remoteFile === undefined && remoteFolders.has(raw))
    ) {
      skip(raw, "kindClash");
      return DONE;
    }

    // Made there by this device, its answer lost, and deleted here since.
    const madeByUs =
      localHash === undefined &&
      remoteFile !== undefined &&
      unkept.created.get(raw) === remoteFile.hash;
    if (remoteFile?.hash === baseHash || madeByUs) {
      // Only this device changed the file.
      if (localHash === undefined) {
        if (remoteFile === undefined) return DONE;
        const deleted = soft(await remote.deleteFile(remoteFile.path, remoteFile.version));
        if (deleted._tag === "Err") return deleted;
        if (deleted.value._tag === "Err") skip(raw, "changedDuringSync");
        else deletedOnServer.push(raw);
        return DONE;
      }
      const sent = await upload(path, remoteFile);
      return sent._tag === "Err" ? sent : DONE;
    }

    if (
      localHash === baseHash &&
      localHash !== undefined &&
      remoteFile === undefined &&
      // Deleted there by this device, the file was put back here since: sent again below.
      !unkept.deleted.has(raw)
    ) {
      // Only the server changed the file: it deleted it.
      const deleted = soft(await local.deleteFile(path, localHash));
      if (deleted._tag === "Err") return deleted;
      // Changed here meanwhile: the next sync sends it back.
      if (deleted.value._tag === "Err") skip(raw, "changedDuringSync");
      else deletedLocally.push(raw);
      return DONE;
    }

    if (remoteFile === undefined) {
      // The server deleted a file changed, or put back, here: the change wins.
      const sent = await upload(path, undefined);
      return sent._tag === "Err" ? sent : DONE;
    }

    if (localHash === baseHash || localHash === undefined) {
      // Only the server changed the file, or this device deleted one changed there.
      const fetched = await download(path, remoteFile, localHash);
      if (fetched._tag === "Err") return fetched;
      // Another program wrote the file while this sync ran.
      if (fetched.value === "localChanged") return settleBoth(path, remoteFile);
      return DONE;
    }

    return settleBoth(path, remoteFile);
  };

  run.step("transfer");
  for (const raw of [...allFiles].toSorted(byPath)) {
    const counted = differs(raw);
    if (counted) {
      if (done > 0) options.onProgress?.(done, total);
      done += 1;
    }
    const path = toPath(raw);
    if (path === undefined || excluded(raw, "file")) continue;
    const synced = await syncFile(raw, path);
    if (synced._tag === "Ok") {
      if (counted) run.fileDone();
      continue;
    }
    // The server failed on this file alone: the others go on, it is tried again later.
    if (synced.error._tag !== "ServerFailed") return synced;
    leaveUnsynced(raw, { _tag: "ServerFailed", status: synced.error.status });
  }

  if (total > 0) options.onProgress?.(total, total);

  run.step("folders");
  const folders = await syncFolders(
    { local, remote: server, base: options.base },
    excluded,
    (folder) => {
      skipped.push(folder);
      run.left(folder.path, folder.reason, "folder");
    },
  );
  if (folders._tag === "Err") return folders;

  // From the list as it is after the sync, so what it uploaded has its time too.
  const modifiedAt = new Map<string, number>();
  const known = new Map<string, ServerFile>();
  for (const entry of folders.value.listed) {
    if (entry.kind !== "file") continue;
    const raw = nfc(entry.path);
    // Changed there meanwhile: neither is that of the version in the base.
    if (nextFiles.get(raw) !== entry.hash) continue;
    known.set(raw, { path: entry.path, version: entry.version, hash: entry.hash });
    if (entry.modifiedAt !== undefined) modifiedAt.set(raw, entry.modifiedAt);
  }

  /** How a file reported as not synced, no longer left so, was resolved; undefined while it is not. */
  const resolvedHow = (raw: string): ResolvedHow | undefined =>
    excluded(raw, "file")
      ? "excluded"
      : nextFiles.has(raw)
        ? "synced"
        : localFiles.has(raw)
          ? undefined
          : "deleted";
  const reports = reportsAfter(
    options.reports ?? NO_REPORT_STATE,
    unsynced,
    resolvedHow,
    now().getTime(),
    options.folderName,
  );
  run.step("reports");
  const unsent = await sendReports(remote, reports.unsent);

  return ok({
    base: {
      files: Object.fromEntries([...nextFiles].toSorted(([a], [b]) => byPath(a, b))),
      folders: folders.value.folders,
    },
    cursor: listing.value.cursor,
    uploaded,
    downloaded,
    deletedOnServer,
    deletedLocally,
    movedOnServer,
    movedLocally,
    conflictCopies,
    skipped,
    unsynced: unsynced.toSorted((a, b) => byPath(a.path, b.path)),
    reports: { reported: reports.reported, unsent },
    // A copy on the server now, or gone from the folder, needs no mark.
    unsentConflictCopies: Object.fromEntries(
      [...unsentCopies].filter(
        ([copy]) => !nextFiles.has(copy) && (localFiles.has(copy) || madeCopies.has(copy)),
      ),
    ),
    modifiedAt: Object.fromEntries([...modifiedAt].toSorted(([a], [b]) => byPath(a, b))),
    known,
  });
};

/**
 * Drops from `sent` what `report`, now kept as the folder's sync state,
 * holds: all but the files it left as they were, which are tried again.
 */
export const settleSent = (sent: SentChanges, report: MirrorReport): void => {
  const left = new Set([...report.skipped, ...report.unsynced].map((file) => file.path));
  forgetSent(
    sent,
    [...sent.deleted, ...sent.created.keys()].filter((raw) => !left.has(raw)),
  );
};

/**
 * What to report after a sync that left `unsynced` unsynced, when
 * `previous` was reported before: each file reported before that is not
 * now unsynced for the same reason, resolved as `resolvedHow` tells (still
 * reported while it is undefined), or "reasonChanged" when it is unsynced
 * for another; then each file newly unsynced for a reason.
 */
const reportsAfter = (
  previous: ReportState,
  unsynced: readonly UnsyncedFile[],
  resolvedHow: (raw: string) => ResolvedHow | undefined,
  at: number,
  keptIn: string | undefined,
): ReportState => {
  const made: Report[] = [];
  const reported: ReportedUnsynced[] = [];
  const now = new Map(unsynced.map((file) => [file.path, file.reason._tag]));
  for (const each of previous.reported) {
    const reason = now.get(each.path);
    if (reason === each.reason) continue;
    const how = reason === undefined ? resolvedHow(each.path) : "reasonChanged";
    const path = toPath(each.path);
    if (how === undefined || path === undefined) reported.push(each);
    else made.push(reportOf({ type: "resolved", path, how }, at));
  }
  for (const { path: raw, reason } of unsynced.toSorted((a, b) => byPath(a.path, b.path))) {
    reported.push({ path: raw, reason: reason._tag });
    const path = toPath(raw);
    const known = previous.reported.some(
      (each) => each.path === raw && each.reason === reason._tag,
    );
    if (known || path === undefined) continue;
    const event: ReportEvent =
      keptIn === undefined
        ? { type: "unsynced", path, reason }
        : { type: "unsynced", path, reason, keptIn };
    made.push(reportOf(event, at));
  }
  return { reported, unsent: [...previous.unsent, ...made] };
};

/**
 * Brings the folders in line once the files are: a folder new on one side
 * is made on the other, one gone from a side is removed from the other if
 * it is empty there. Returns the folders both sides now hold, and the
 * server's list it worked from, taken once the files were synced.
 */
const syncFolders = async (
  options: Pick<MirrorOptions, "local" | "remote" | "base">,
  excluded: (path: string, kind: "file" | "folder") => boolean,
  skip: (folder: SkippedPath) => void,
): AsyncResult<
  { readonly folders: string[]; readonly listed: readonly ListEntry[] },
  MirrorError
> => {
  const { local, remote } = options;
  const listing = await remote.list();
  if (listing._tag === "Err") return listing;
  const localListing = await local.list();
  if (localListing._tag === "Err") return localListing;
  const remoteFolders = new Map<string, NotePath>();
  for (const entry of listing.value.entries) {
    if (entry.kind === "folder") remoteFolders.set(nfc(entry.path), entry.path);
  }
  const localFolders = new Set<string>();
  for (const entry of localListing.value)
    if (entry.kind === "folder") localFolders.add(nfc(entry.path));
  const base = new Set(options.base.folders);
  const result: string[] = [];

  // Deepest first, so a folder is empty by the time it is its turn.
  const all = [...new Set([...localFolders, ...remoteFolders.keys(), ...base])].toSorted(
    (a, b) => b.split("/").length - a.split("/").length || byPath(a, b),
  );
  for (const raw of all) {
    const path = toPath(raw);
    if (path === undefined || excluded(raw, "folder")) continue;
    const here = localFolders.has(raw);
    const there = remoteFolders.get(raw);
    if (here && there !== undefined) {
      result.push(raw);
    } else if (here) {
      if (base.has(raw)) {
        const removed = soft(await local.deleteFolder(path));
        if (removed._tag === "Err") return removed;
        if (removed.value._tag === "Err") result.push(raw);
      } else {
        const made = soft(await remote.createFolder(path));
        if (made._tag === "Err") return made;
        result.push(raw);
      }
    } else if (there !== undefined) {
      if (base.has(raw)) {
        const removed = soft(await remote.deleteFolder(there));
        if (removed._tag === "Err") return removed;
      } else {
        const made = soft(await local.createFolder(path));
        if (made._tag === "Err") return made;
        if (made.value._tag === "Err")
          skip({ path: raw, reason: "cannotHold", detail: made.value.error.reason });
        else result.push(raw);
      }
    }
  }
  return ok({ folders: result.toSorted(byPath), listed: listing.value.entries });
};
