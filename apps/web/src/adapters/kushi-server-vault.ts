// The Kushi server adapter (Kushi 伺服器轉接器): a vault on a Kushi server, read
// and written through the sync protocol. The file list is kept on the
// device, in the local cache (本機快取) with the notes downloaded so far; a
// note's text is downloaded when it is opened or its preview shown, or every note's at once when
// the device's Offline Access (離線存取) keeps them all in the browser, and an
// attachment's bytes when they are used.
// Offline, notes are still written and created, files deleted, and folders
// made or removed:
// the changes wait in the pending list (待送清單) and go once the server can
// be reached. Renaming and moving wait for the connection (ADR 0011). A
// change the server will not take (too large) holds the list up: it is
// reported (回報) to the activity log when it starts and once it goes, as
// the sync engine reports a file it leaves unsynced.
// The tasks file is always kept on the device, and one changed here and on
// another device is merged as it is sent, never made a conflict copy.
// Beyond the `Vault` minimum it has the `watch` capability: the server
// pushes what other devices change (即時推送); `readMany`, which keeps what it
// reads in the local cache as opening a note does; `thumbnail`, made by the
// server; moving a folder in one step
// and renaming with links, done by the server; and `trashFile`: deleted
// files go to the server's trash (垃圾桶), offline too, once it is reached.
import { mergerFor } from "@kushi/core/core/tasks/index.ts";
import {
  AlreadyExists,
  ChangedOutside,
  childPath,
  FileNotFound,
  FileTooLarge,
  type FileVersion,
  FolderNotEmpty,
  foldersAbove,
  isInDotEntry,
  isNote,
  isWithin,
  nameOf,
  type NoteFile,
  type NotePath,
  NoteTooLarge,
  NotUtf8,
  type Vault,
  VaultAccessFailed,
  type VaultEntry,
  type VaultFolder,
  type WrittenVersion,
} from "@kushi/core/core/vault/index.ts";
import {
  type AsyncResult,
  err,
  ok,
  type Result,
  unreachable,
} from "@kushi/core/lib/result/index.ts";
import { decodeUtf8, encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import {
  type DiagnosticId,
  failureOf,
  fileAt,
  folderAt as folderPath,
  type NOTE_SOURCES,
  noRecorder,
  type Recorder,
} from "@kushi/core/sync/diagnostics/index.ts";
import {
  type BatchNote,
  type ChangeEvent,
  type ContentHash,
  conflictCopyPath,
  createRelinkLog,
  type Cursor,
  type ExtendedCapabilities,
  followChanges,
  type ReportState,
  type MoveOptions,
  NO_REPORT_STATE,
  type UnsyncedReason,
  writeRedoingRelinks,
  type Unsubscribe,
  type ListedFile,
  type ListedFolder,
  type ListEntry,
  type RequestError,
  serverCapabilities,
  ServerFailed,
  type ServerVault,
  type ServerVersion,
  exceededLimit,
  SIZE_LIMITS,
  type SizeLimits,
  type TooLarge,
  type VersionConflict,
  type Written,
  modifiedAtAfter,
  withModifiedAt,
} from "@kushi/core/sync/index.ts";
import {
  type CachedListing,
  type CachedNote,
  type LocalCache,
  memoryCache,
  type PendingChange,
} from "./local-cache.ts";
import type { OfflineAccess, RemoteStatus, RemoteVault, SyncedAdapter } from "./remote-vault.ts";
import { reportQueue } from "./report-queue.ts";
import { sha256Hex } from "./sha256.ts";

/** A request that could not be made or was refused: the vault cannot be reached. */
const accessFailed = (error: RequestError | TooLarge) => new VaultAccessFailed(error);

/** The server cannot be reached, and what was asked needs it: a move, or a note never downloaded. */
export class Offline {
  readonly _tag = "Offline";
}

type MutableFolder = { readonly entry: VaultFolder; readonly children: VaultEntry[] };

/** What `treeOf` takes of a file list's entry; a file the local copy could not look at has no version. */
export type EntryInTree =
  | ListedFolder
  | (Pick<ListedFile, "kind" | "path" | "modifiedAt"> & { readonly version?: ServerVersion });

/** The file list as the nested tree `listTree` gives, dot entries and what is inside them left out. */
export const treeOf = (entries: readonly EntryInTree[]): VaultEntry[] => {
  const top: VaultEntry[] = [];
  const folders = new Map<NotePath, MutableFolder>();
  const childrenOf = (path: NotePath): VaultEntry[] => {
    const above = foldersAbove(path).at(-1);
    return above === undefined ? top : folderAt(above).children;
  };
  const folderAt = (path: NotePath): MutableFolder => {
    const known = folders.get(path);
    if (known !== undefined) return known;
    const children: VaultEntry[] = [];
    const folder = {
      entry: { kind: "folder", name: nameOf(path), path, children },
      children,
    } as const;
    folders.set(path, folder);
    childrenOf(path).push(folder.entry);
    return folder;
  };
  for (const entry of entries) {
    if (isInDotEntry(entry.path)) continue;
    if (entry.kind === "folder") folderAt(entry.path);
    else {
      const { path, modifiedAt, version } = entry;
      childrenOf(path).push({
        kind: "file",
        name: nameOf(path),
        path,
        ...withModifiedAt(modifiedAt),
        ...(version === undefined ? {} : { version: versionOf(version) }),
      });
    }
  }
  return top;
};

const versionOf = (token: string): FileVersion => ({ token });

/** What the server wrote, as the vault gives it. */
const writtenVersion = ({ version, modifiedAt }: Written): WrittenVersion => ({
  ...versionOf(version),
  ...withModifiedAt(modifiedAt),
});

/** A refusal a write and a move share, as the vault names it. */
const refusal = (error: VersionConflict | FileNotFound | RequestError) => {
  switch (error._tag) {
    case "VersionConflict":
      return new ChangedOutside(error.path);
    case "FileNotFound":
      return error;
    case "Unauthenticated":
    case "Forbidden":
    case "IncompatibleApiVersion":
    case "ServerUnreachable":
    case "ServerFailed":
      return accessFailed(error);
    default:
      return unreachable(error);
  }
};

/** A write's own refusal, as the vault names it. Only notes are written: TooLarge is over the note's limit. */
const writeError = (error: VersionConflict | FileNotFound | TooLarge | RequestError) =>
  error._tag === "TooLarge" ? new NoteTooLarge(error.path, error.limit) : refusal(error);

const createError = (error: AlreadyExists | FileNotFound | TooLarge | RequestError) =>
  error._tag === "AlreadyExists" || error._tag === "FileNotFound" ? error : accessFailed(error);

/** A file's creation refused, as the vault names it: a file too large is refused as such. */
const createFileError = (error: AlreadyExists | FileNotFound | TooLarge | RequestError) => {
  switch (error._tag) {
    case "TooLarge":
      return new FileTooLarge(error.path, error.limit);
    case "AlreadyExists":
    case "FileNotFound":
      return error;
    case "Unauthenticated":
    case "Forbidden":
    case "IncompatibleApiVersion":
    case "ServerUnreachable":
    case "ServerFailed":
      return accessFailed(error);
    default:
      return unreachable(error);
  }
};

/** A move's own refusal, as the vault names it. */
const moveError = (error: VersionConflict | AlreadyExists | FileNotFound | RequestError) =>
  error._tag === "AlreadyExists" ? error : refusal(error);

/** The paths a change touches. */
const pathsOf = (event: ChangeEvent): NotePath[] => {
  switch (event.type) {
    case "write":
    case "delete":
      return [event.path];
    case "create":
      return [event.entry.path];
    case "moveFile":
    case "moveFolder":
      return [event.from, event.to];
    default:
      return unreachable(event);
  }
};

/** The version a change gives a file, when it gives one. */
const versionGiven = (event: ChangeEvent): string | undefined =>
  event.type === "write"
    ? event.version
    : event.type === "create" && event.entry.kind === "file"
      ? event.entry.version
      : undefined;

const moveKey = (from: NotePath, to: NotePath): string => `move:${from}\u0000${to}`;
const folderKey = (path: NotePath): string => `folder:${path}`;
const deleteKey = (path: NotePath): string => `delete:${path}`;

/**
 * How a change without a version (a move, a folder created, a deletion) is
 * known among this device's own; undefined for other changes.
 */
const unversionedKeyOf = (event: ChangeEvent): string | undefined =>
  event.type === "moveFile" || event.type === "moveFolder"
    ? moveKey(event.from, event.to)
    : event.type === "delete"
      ? deleteKey(event.path)
      : event.type === "create" && event.entry.kind === "folder"
        ? folderKey(event.entry.path)
        : undefined;

/** How long to wait before connecting again: longer each time, a minute at most. */
const backOff = (attempt: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, Math.min(1000 * 2 ** attempt, 60_000)));

/** A setting kept on the device, read and written as it is used. */
export type DeviceSetting<T> = {
  readonly read: () => T;
  readonly write: (value: T) => void;
};

export type KushiServerAdapterOptions = {
  /** Waits before connecting again after the live connection dropped; tests hold it. */
  readonly reconnectWait?: (attempt: number) => Promise<void>;
  /** Where the file list, the notes and the pending list are kept; in memory by default. */
  readonly cache?: LocalCache;
  /** Offline Access (離線存取) on this device; the notes seen, and not remembered, by default. */
  readonly offlineAccess?: DeviceSetting<OfflineAccess>;
  /** The time now, which names conflict copies. */
  readonly now?: () => Date;
  /** Where the browser says it went offline or online; `window` by default. */
  readonly events?: EventTarget;
  /** How long to wait, offline, before trying the server again (ms). */
  readonly retryEvery?: number;
  /** The server's origin, which the sync status shows. */
  readonly server?: string;
  /** The vault's ID on that server. */
  readonly vaultId?: string;
  /** Syncs the vault to a folder on this computer, where the browser can pick one. */
  readonly syncToFolder?: RemoteStatus["syncToFolder"];
  /** The size limits the server holds files to; tests make them small. Every deployment's by default. */
  readonly limits?: SizeLimits;
  /** Where losing and finding the server, and sending what waited, are recorded (診斷紀錄); nowhere by default. */
  readonly recorder?: Recorder;
  /** The same server, whose requests are part of the operation with this ID in the Diagnostic Log. */
  readonly serverFor?: (operation: DiagnosticId) => ServerVault;
};

/** How many notes one batch read asks for. */
const BATCH = 200;

/** How often in a row a file is merged again because it changed on the server meanwhile. */
const MERGE_ATTEMPTS = 5;

/** Whether `error` says the server could not be reached, rather than refused. */
const isRequestError = (error: { readonly _tag: string }): error is RequestError =>
  error._tag === "ServerUnreachable" ||
  error._tag === "ServerFailed" ||
  error._tag === "Unauthenticated" ||
  error._tag === "Forbidden" ||
  error._tag === "IncompatibleApiVersion";

/**
 * What a request is about: the vault as a whole (its list, a move, a
 * folder, a note's text) or one file on its own (created by an import, an image's thumbnail).
 */
type Scope = "vault" | "file";

/**
 * Whether `error` says the server is out of reach, so the vault goes
 * offline. A server failing (5xx) on a request about the vault is taken as
 * out of reach too; on one file on its own, only that file fails.
 */
const unreachableServer = (error: { readonly _tag: string }, scope: Scope = "vault"): boolean =>
  error._tag === "ServerUnreachable" || (scope === "vault" && error._tag === "ServerFailed");

/**
 * The vault `name` on a Kushi server, through `server`. The file list stays
 * on the device and is brought up to date from the server's change log each
 * time the vault is listed.
 */
export const kushiServerVault = (name: string, server: ServerVault): RemoteVault =>
  kushiServerAdapter(name, server).vault;

/**
 * The vault `name` on a Kushi server, with its capabilities. `watch` tells
 * of each path another device changes, as the server pushes it; what this
 * device wrote itself is left out. `renameWithLinks` and `moveFolder` move
 * on the server in one step. A write that finds the note changed only by
 * the server rewriting its links for a rename makes the same rewrites and
 * is sent again (衝突時重做改寫連結), unless it then has nothing of its own.
 */
export const kushiServerAdapter = (
  name: string,
  server: ServerVault,
  options: KushiServerAdapterOptions = {},
): SyncedAdapter => {
  const relinks = createRelinkLog();
  /** The versions this device wrote, until the server pushes them back. */
  const ours = new Set<string>();
  /**
   * The writes and creates on their way. The server may push a change
   * before the request that made it has its answer: what is pushed waits
   * for them, so this device's own changes are known as its own.
   */
  const onTheirWay = new Set<Promise<unknown>>();
  const track = <T>(request: Promise<T>): Promise<T> => {
    onTheirWay.add(request);
    void request.finally(() => onTheirWay.delete(request));
    return request;
  };
  /**
   * This device's moves, the folders above where they went, and the files
   * it deleted, until the server pushes them back; a move's entry names its
   * folders.
   */
  const ownUnversioned = new Map<string, readonly string[]>();
  const wrote = (version: string) => {
    ours.add(version);
    return versionOf(version);
  };
  /** A write or create, on its way while it is sent, its version taken as this device's own. */
  const own =
    <A extends unknown[], E>(
      call: (...args: A) => AsyncResult<Written, E>,
    ): ((...args: A) => AsyncResult<Written, E>) =>
    (...args) =>
      track(
        call(...args).then((result) => {
          if (result._tag === "Ok") ours.add(result.value.version);
          return result;
        }),
      );
  // What makes requests takes which server to ask (`asked`): `server`, or the
  // same one for an operation of the Diagnostic Log (`serverFor`).
  const ownCreate = (asked: ServerVault, ...args: Parameters<ServerVault["create"]>) =>
    own(asked.create)(...args);
  /**
   * Writes the note at `path`, its links rewritten again where the server
   * rewrote them for a rename meanwhile (衝突時重做改寫連結).
   */
  const ownWrite = (asked: ServerVault, path: NotePath, text: string, expected: ServerVersion) =>
    track(
      writeRedoingRelinks(asked, relinks, () => refresh(asked), { path, text, expected }).then(
        (result) => {
          if (result._tag === "Ok") ours.add(result.value.version);
          return result;
        },
      ),
    );

  const cache = options.cache ?? memoryCache();
  const now = options.now ?? (() => new Date());
  const events = options.events ?? (typeof window === "undefined" ? undefined : window);
  const retryEvery = options.retryEvery ?? 15_000;
  const limits = options.limits ?? SIZE_LIMITS;
  const recorder = options.recorder ?? noRecorder;
  const { serverFor } = options;
  const serverOf = (operation: DiagnosticId | undefined): ServerVault =>
    operation === undefined ? server : (serverFor?.(operation) ?? server);

  /** The file list as the server last gave it. */
  let listed: CachedListing | undefined;
  /** The changes not yet sent, oldest first. */
  let pending: PendingChange[] = [];
  /** The changes waiting reported as not synced, and the reports not sent yet. */
  let reports: ReportState = NO_REPORT_STATE;
  /**
   * A version Kushi was given for a change made offline, and the server's
   * version it became once sent: the note Kushi holds is that version.
   */
  const sentAs = new Map<NotePath, { readonly token: string; readonly server: ServerVersion }>();
  let online = true;
  /** How many requests bringing the file list up to date are on their way. */
  let refreshing = 0;
  /** When the file list last matched the server's with nothing waiting to be sent. */
  let lastSynced: Date | undefined;
  let offlineAccess = options.offlineAccess?.read() ?? "opened";
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };

  /** What the cache holds, loaded once before anything else. */
  let loading: Promise<void> | undefined;
  const loaded = () => {
    loading ??= (async () => {
      listed = await cache.readListing();
      pending = [...(await cache.readPending())];
      reports = await cache.readReports();
      notify();
    })();
    return loading;
  };

  const savePending = () => {
    notify();
    return cache.writePending([...pending]);
  };

  // The connection --------------------------------------------------------

  let retry: ReturnType<typeof setTimeout> | undefined;
  const setOnline = (value: boolean, why?: RequestError) => {
    if (value === online) return;
    online = value;
    recorder.record({
      _tag: "ConnectionChanged",
      server: value ? "reached" : "unreachable",
      ...(why === undefined ? {} : failureOf(why)),
      waiting: pending.length,
    });
    clearTimeout(retry);
    retry = undefined;
    if (!online) retry = setTimeout(() => void reconnect(), retryEvery);
    notify();
    if (online) void sendPending();
  };

  /** `result`, telling the connection what it found: through, or not reached. */
  const reached = <T, E extends { readonly _tag: string }>(
    result: Result<T, E>,
    scope: Scope = "vault",
  ): Result<T, E> => {
    if (result._tag === "Ok") setOnline(true);
    else if (unreachableServer(result.error, scope)) {
      setOnline(false, isRequestError(result.error) ? result.error : undefined);
    }
    return result;
  };

  // The file list ---------------------------------------------------------

  /** Brings the file list up to date with the server, and keeps it; syncing meanwhile. */
  const refresh = async (asked = server): AsyncResult<void, RequestError> => {
    refreshing += 1;
    notify();
    try {
      const refreshed = await refreshList(asked);
      if (refreshed._tag === "Ok" && pending.length === 0) lastSynced = now();
      if (refreshed._tag === "Ok") void reportsKept.send();
      return refreshed;
    } finally {
      refreshing -= 1;
      notify();
    }
  };

  const refreshList = async (asked: ServerVault): AsyncResult<void, RequestError> => {
    if (listed === undefined) {
      const listing = reached(await asked.list());
      if (listing._tag === "Err") return listing;
      askedForTimes = true;
      listed = { entries: listing.value.entries, cursor: listing.value.cursor };
    } else {
      const from = listed.cursor;
      const changes = reached(await asked.changesSince(from));
      if (changes._tag === "Err") {
        const error = changes.error;
        if (error._tag !== "CursorExpired") return err(error);
        // The server no longer knows the cursor: list the vault from scratch.
        listed = undefined;
        return refreshList(asked);
      }
      // Another refresh took these changes meanwhile: they are followed once, the rest from there.
      if (listed?.cursor !== from) return refreshList(asked);
      listed = {
        entries: relinks.follow(listed.entries, changes.value.changes),
        cursor: changes.value.cursor,
      };
      await fillInTimes(asked);
    }
    await cache.writeListing(listed);
    if (offlineAccess === "browser") void fetchAll();
    void fetchMerged();
    return ok(undefined);
  };

  /** Whether the server was asked for the whole file list since the page loaded. */
  let askedForTimes = false;
  /**
   * A file list kept before the server gave modification times (修改時間)
   * has none, and following changes gives them only to files that change:
   * the rest are asked for, once, as an older server gives none. Only the
   * times are taken, so the changes are still followed in order.
   */
  const fillInTimes = async (asked: ServerVault): Promise<void> => {
    const lacksTime = (entry: ListEntry) => entry.kind === "file" && entry.modifiedAt === undefined;
    if (askedForTimes || listed === undefined || !listed.entries.some(lacksTime)) return;
    const listing = reached(await asked.list());
    // The list held is still good; the times are asked for next time.
    if (listing._tag === "Err") return;
    askedForTimes = true;
    const given = new Map(listing.value.entries.map((entry) => [entry.path, entry]));
    listed = {
      ...listed,
      entries: listed.entries.map((entry) => {
        const fresh = given.get(entry.path);
        return entry.kind === "file" &&
          fresh?.kind === "file" &&
          fresh.version === entry.version &&
          fresh.modifiedAt !== undefined
          ? { ...entry, modifiedAt: fresh.modifiedAt }
          : entry;
      }),
    };
  };

  /** Puts what a request to the server did into the file list, before the next refresh. */
  const listedNow = (entry: ListEntry) => {
    if (listed === undefined) return;
    const others = listed.entries.filter((each) => each.path !== entry.path);
    listed = { ...listed, entries: [...others, entry] };
  };

  /** Takes what a request to the server deleted out of the file list, before the next refresh. */
  const unlistedNow = (path: NotePath) => {
    if (listed === undefined) return;
    listed = { ...listed, entries: listed.entries.filter((each) => each.path !== path) };
  };

  /** The file list as this device has it: the server's, with the changes waiting on top. */
  const localEntries = (): Map<NotePath, ListEntry> => {
    const entries = new Map((listed?.entries ?? []).map((entry) => [entry.path, entry]));
    const addFolders = (path: NotePath) => {
      for (const folder of foldersAbove(path)) {
        if (!entries.has(folder)) entries.set(folder, { kind: "folder", path: folder });
      }
    };
    for (const change of pending) {
      switch (change.type) {
        case "write":
        case "create": {
          addFolders(change.path);
          entries.set(change.path, {
            kind: "file",
            path: change.path,
            version: change.token,
            hash: "",
            ...modifiedAtAfter(change, entries.get(change.path)),
          });
          break;
        }
        case "createFolder":
          addFolders(change.path);
          entries.set(change.path, { kind: "folder", path: change.path });
          break;
        case "delete":
        case "removeFolder":
          entries.delete(change.path);
          break;
        default:
          unreachable(change);
      }
    }
    return entries;
  };

  /** The version Kushi knows the file at `path` by, for the server's `version` of it. */
  const shownVersion = (path: NotePath, version: string): string => {
    const sent = sentAs.get(path);
    return sent?.server === version ? sent.token : version;
  };

  /** The server's version for the version `expected` Kushi holds of `path`. */
  const serverVersion = (path: NotePath, expected: string): ServerVersion => {
    const sent = sentAs.get(path);
    return sent?.token === expected ? sent.server : expected;
  };

  /** The version of the file at `path` on this device; undefined when no file is there. */
  const localVersion = (path: NotePath): string | undefined => {
    const entry = localEntries().get(path);
    if (entry?.kind !== "file") return undefined;
    return pending.some((change) => "token" in change && change.token === entry.version)
      ? entry.version
      : shownVersion(path, entry.version);
  };

  /** The last change waiting to be sent to the file at `path`. */
  const lastWaitingAt = (path: NotePath) =>
    pending.findLast(
      (change) =>
        (change.type === "write" || change.type === "create" || change.type === "delete") &&
        change.path === path,
    );

  /** The note waiting to be sent at `path`, written or created offline and not deleted since. */
  const waitingAt = (path: NotePath) => {
    const last = lastWaitingAt(path);
    return last !== undefined && "text" in last ? last : undefined;
  };

  /**
   * Deletes the file at `path` on the server, still at `version`, into its
   * trash (垃圾桶), on its way like a move: what it logs is this device's own.
   */
  const deleteOnServer = async (asked: ServerVault, path: NotePath, version: ServerVersion) => {
    const key = deleteKey(path);
    ownUnversioned.set(key, []);
    const deleted = reached(await track(asked.deleteFile(path, version)));
    if (deleted._tag === "Ok") {
      unlistedNow(path);
      sentAs.delete(path);
    } else {
      // Nothing was logged: nothing comes back.
      ownUnversioned.delete(key);
    }
    return deleted;
  };

  // Sending the pending list ----------------------------------------------

  /** The version of each note the cache holds; read from the cache once, when first needed. */
  let cachedVersions: Map<NotePath, ServerVersion> | undefined;
  const keepNotes = async (notes: readonly CachedNote[]) => {
    for (const note of notes) cachedVersions?.set(note.path, note.version);
    await cache.writeNotes(notes);
  };
  const keepNote = (note: CachedNote) => keepNotes([note]);

  /**
   * Every path here and on the server, where a file deleted here may still
   * be: the names a conflict copy must not take.
   */
  const takenPaths = (): ReadonlySet<string> =>
    new Set<string>([
      ...localEntries().keys(),
      ...(listed?.entries ?? []).map((entry) => entry.path),
    ]);

  /**
   * Sends one change. "sent" with the server's version of a note when it
   * has one, or the conflict copy (`copy`) its text went to instead, or
   * `refused` when the server did not take it and it is not tried again; "stop"
   * when the server cannot be reached or refuses this device, so the change
   * stays and the list waits: `tooLarge`, the server's limit, when the
   * server will not take the note as it is.
   */
  type Sent =
    | {
        readonly _tag: "sent";
        readonly version?: ServerVersion;
        readonly copy?: { readonly path: NotePath; readonly version: ServerVersion };
        readonly refused?: true;
      }
    | {
        readonly _tag: "stop";
        readonly why: RequestError | TooLarge;
        readonly tooLarge?: number;
      };
  const sent = (version?: ServerVersion): Sent =>
    version === undefined ? { _tag: "sent" } : { _tag: "sent", version };
  const refusedForGood: Sent = { _tag: "sent", refused: true };
  /**
   * What an error every request may give does to the change being sent: it
   * stays waiting, as the server never took it. A file too large does too.
   */
  const stopOn = (error: RequestError | TooLarge): Sent => {
    switch (error._tag) {
      case "TooLarge":
        return { _tag: "stop", why: error, tooLarge: error.limit };
      case "Unauthenticated":
      case "Forbidden":
      case "IncompatibleApiVersion":
      case "ServerUnreachable":
      case "ServerFailed":
        return { _tag: "stop", why: error };
      default:
        return unreachable(error);
    }
  };

  /**
   * Puts `text` in a conflict copy (衝突副本) beside `path`, the change made
   * offline kept when the server's note changed meanwhile, logged as a copy
   * of `of` (`path` itself unless told). "stop" when the server cannot be
   * reached or will not take it, to try again later.
   */
  const sendConflictCopy = async (
    asked: ServerVault,
    path: NotePath,
    text: string,
    of: NotePath = path,
  ): Promise<Sent> => {
    const copy = conflictCopyPath(path, now(), takenPaths());
    const created = reached(await ownCreate(asked, copy, encodeUtf8(text), { conflictOf: of }));
    if (created._tag === "Ok") {
      listedNow({ kind: "file", path: copy, ...created.value });
      return { _tag: "sent", copy: { path: copy, version: created.value.version } };
    }
    // A file stands where a folder above should be: the copy goes to the top.
    if (created.error._tag === "FileNotFound" && foldersAbove(path).length > 0) {
      return sendConflictCopy(asked, childPath(undefined, nameOf(path)), text, of);
    }
    const error = created.error;
    return error._tag === "AlreadyExists" || error._tag === "FileNotFound"
      ? refusedForGood
      : stopOn(error);
  };

  /**
   * The hashes of what was sent to each path with no answer: the server may
   * have taken it all the same.
   */
  const unanswered = new Map<NotePath, Set<ContentHash>>();
  const noAnswer = async (path: NotePath, text: string) => {
    const hashes = unanswered.get(path) ?? new Set();
    unanswered.set(path, hashes.add(await sha256Hex(encodeUtf8(text))));
  };

  /**
   * The file the server has at `path`, when it is what this device sent
   * there and no other's change: `text`, being sent again, or an earlier
   * text whose answer was lost (`current` tells which). Known by its hash;
   * after the page loads again, only `text` is.
   */
  const alreadyTaken = async (
    asked: ServerVault,
    path: NotePath,
    text: string,
  ): AsyncResult<
    { readonly entry: ListedFile; readonly current: boolean } | undefined,
    RequestError
  > => {
    const refreshed = await refresh(asked);
    if (refreshed._tag === "Err") return refreshed;
    const entry = listed?.entries.find((each) => each.path === path);
    if (entry?.kind !== "file") return ok(undefined);
    const current = entry.hash === (await sha256Hex(encodeUtf8(text)));
    return ok(
      current || unanswered.get(path)?.has(entry.hash) === true ? { entry, current } : undefined,
    );
  };

  /** The note at `path`, waiting as `token`, is on the server as `written`. */
  const noteSent = async (
    path: NotePath,
    text: string,
    token: string,
    written: Written,
  ): Promise<Sent> => {
    const { version, hash } = written;
    listedNow({ kind: "file", path, ...written });
    unanswered.delete(path);
    sentAs.set(path, { token, server: version });
    await keepNote({ path, text, version, hash });
    return sent(version);
  };

  /**
   * Merges `text` into what the server has at `path`, another file or
   * version than the change expected, for a file that is merged
   * (`mergerFor`). Undefined for any other, or when either text cannot be.
   * What the server has is always read and merged, even where it may be what
   * this device sent with its answer lost: a merge once taken holds more
   * than the app here knows, and must not be written over.
   */
  const sendMerged = async (
    asked: ServerVault,
    path: NotePath,
    text: string,
    token: string,
  ): Promise<Sent | undefined> => {
    const merge = mergerFor(path);
    if (merge === undefined) return undefined;
    for (let attempt = 0; attempt < MERGE_ATTEMPTS; attempt += 1) {
      const read = reached(await asked.read(path));
      if (read._tag === "Err") {
        if (read.error._tag === "FileNotFound") return createSent(asked, path, text, token);
        return stopOn(read.error);
      }
      const theirs = decodeUtf8(read.value.content);
      if (theirs._tag === "Err") return undefined;
      const merged = merge(theirs.value, text);
      if (merged._tag === "Err") return undefined;
      const { version, hash } = read.value;
      // Nothing here the server does not have: writing it again would have other devices do so too.
      const written: Result<Written, VersionConflict | FileNotFound | TooLarge | RequestError> =
        merged.value === theirs.value
          ? ok({ version, hash })
          : reached(await ownWrite(asked, path, merged.value, version));
      if (written._tag === "Ok") {
        if (merged.value === text) return noteSent(path, text, token, written.value);
        listedNow({ kind: "file", path, ...written.value });
        // The app has not seen what was merged: its version is not the server's.
        sentAs.delete(path);
        await keepNote({ path, text: merged.value, ...written.value });
        changedHere.push(path);
        // Without its version: a write made here meanwhile lacks what was merged, so it must
        // not be built on this one, but found to clash and merged in its turn (`settle`).
        return sent();
      }
      const { error } = written;
      if (error._tag !== "VersionConflict" && error._tag !== "FileNotFound") return stopOn(error);
    }
    // Other devices got there first each time: it waits, for a while.
    setTimeout(() => void sendPending(), retryEvery);
    return stopOn(new ServerFailed(409));
  };

  /**
   * The server has another file, or version, at `path` than the change
   * expected. One that can be merged is; one this device sent before is
   * built on; else `otherwise`.
   */
  const settleClash = async (
    asked: ServerVault,
    path: NotePath,
    text: string,
    token: string,
    otherwise: () => Promise<Sent>,
  ): Promise<Sent> => {
    const merged = await sendMerged(asked, path, text, token);
    if (merged !== undefined) return merged;
    // The app goes on showing its own text otherwise, as if the tasks file were still its.
    if (mergerFor(path) !== undefined) changedHere.push(path);
    const taken = await alreadyTaken(asked, path, text);
    if (taken._tag === "Err") return stopOn(taken.error);
    if (taken.value === undefined) return otherwise();
    const { entry, current } = taken.value;
    if (current) return noteSent(path, text, token, entry);
    return sendOne(asked, { type: "write", path, text, token, base: entry.version });
  };

  const createSent = async (
    asked: ServerVault,
    path: NotePath,
    text: string,
    token: string,
    conflictOf?: NotePath,
  ): Promise<Sent> => {
    const created = reached(
      await ownCreate(
        asked,
        path,
        encodeUtf8(text),
        conflictOf === undefined ? {} : { conflictOf },
      ),
    );
    if (created._tag === "Ok") return noteSent(path, text, token, created.value);
    const error = created.error;
    const copy = () => sendConflictCopy(asked, path, text, conflictOf);
    if (error._tag === "AlreadyExists") return settleClash(asked, path, text, token, copy);
    if (error._tag === "FileNotFound") return copy();
    if (unreachableServer(error)) await noAnswer(path, text);
    return stopOn(error);
  };

  const sendOne = async (asked: ServerVault, change: PendingChange): Promise<Sent> => {
    switch (change.type) {
      case "write": {
        const { path, text, base, token } = change;
        const written = reached(await ownWrite(asked, path, text, base));
        if (written._tag === "Ok") return noteSent(path, text, token, written.value);
        const error = written.error;
        if (error._tag === "VersionConflict") {
          return settleClash(asked, path, text, token, () => sendConflictCopy(asked, path, text));
        }
        // Deleted on the server meanwhile: the note comes back with what was written here.
        if (error._tag === "FileNotFound") return createSent(asked, path, text, token);
        if (unreachableServer(error)) await noAnswer(path, text);
        return stopOn(error);
      }
      case "create":
        return createSent(asked, change.path, change.text, change.token, change.conflictOf);
      case "delete": {
        const { path, base } = change;
        const deleted = await deleteOnServer(asked, path, base);
        if (deleted._tag === "Ok") return sent();
        const error = deleted.error;
        // Gone from there already, as asked.
        if (error._tag === "FileNotFound") return sent();
        if (error._tag !== "VersionConflict") return stopOn(error);
        const refreshed = await refresh(asked);
        if (refreshed._tag === "Err") return stopOn(refreshed.error);
        // Only the server rewrote its links, for a rename: nobody changed it since.
        if (relinks.between(base, error.current) !== undefined) {
          return sendOne(asked, { ...change, base: error.current });
        }
        reportChangedElsewhere(path);
        changedHere.push(path);
        return refusedForGood;
      }
      case "createFolder": {
        const created = reached(await asked.createFolder(change.path));
        // There already, as asked.
        if (created._tag === "Ok" || created.error._tag === "AlreadyExists") return sent();
        return isRequestError(created.error) ? stopOn(created.error) : refusedForGood;
      }
      case "removeFolder": {
        const removed = reached(await asked.deleteFolder(change.path));
        // Gone from there already, as asked.
        if (removed._tag === "Ok" || removed.error._tag === "FileNotFound") return sent();
        return isRequestError(removed.error) ? stopOn(removed.error) : refusedForGood;
      }
      default:
        return unreachable(change);
    }
  };

  /** Where in the list the deletion of the file as `change` leaves it waits; -1 when there is none. */
  const deletionOf = (change: PendingChange) =>
    "token" in change
      ? pending.findIndex((each) => each.type === "delete" && each.base === change.token)
      : -1;

  /**
   * Has the deletion waiting for `change`, now sent, delete what the server
   * made of it: the note at its new version, or, for a note created where
   * another device made one, its conflict copy. An edit whose text went to a
   * conflict copy leaves the deletion as it is: the server refuses it, as the
   * file changed there.
   */
  const settleDeletion = (change: PendingChange, { version, copy }: Sent & { _tag: "sent" }) => {
    const at = deletionOf(change);
    if (at === -1) return;
    if (version !== undefined) pending[at] = { type: "delete", path: change.path, base: version };
    else if (copy !== undefined && change.type === "create") {
      pending[at] = { type: "delete", path: copy.path, base: copy.version };
    }
  };

  /**
   * Takes off the list `change`, the first in it, too large for the server,
   * when the file is deleted after it: only the deletion is left to send, of
   * the file as the server has it, or nothing for a note never sent.
   * Whether it did.
   */
  const dropDeleted = (change: PendingChange): boolean => {
    const at = deletionOf(change);
    if (at === -1 || pending[0] !== change) return false;
    if (change.type === "write") {
      pending[at] = { type: "delete", path: change.path, base: change.base };
    } else {
      pending.splice(at, 1);
      reportResolved(change.path, "deleted");
    }
    pending.shift();
    return true;
  };

  /**
   * Takes `change` off the list once sent; one written again meanwhile now
   * builds on the server's version, or, without one, is created anew, which
   * clashes with a file the server has.
   */
  const settle = (change: PendingChange, outcome: Sent & { _tag: "sent" }) => {
    settleDeletion(change, outcome);
    const { version } = outcome;
    const index = pending.indexOf(change);
    if (index !== -1) {
      pending.splice(index, 1);
      return;
    }
    if (!("token" in change)) return;
    const later = pending.findIndex(
      (each) => (each.type === "write" || each.type === "create") && each.path === change.path,
    );
    const replaced = pending[later];
    if (replaced === undefined || !("text" in replaced)) return;
    const modified = withModifiedAt(replaced.modifiedAt);
    pending[later] =
      version === undefined
        ? {
            type: "create",
            path: replaced.path,
            text: replaced.text,
            token: replaced.token,
            ...modified,
            ...(replaced.type === "create" && replaced.conflictOf !== undefined
              ? { conflictOf: replaced.conflictOf }
              : {}),
          }
        : {
            type: "write",
            path: replaced.path,
            text: replaced.text,
            base: version,
            token: replaced.token,
            ...modified,
          };
  };

  // Reports (回報) of changes the server will not take ------------------------

  const reportsKept = reportQueue(server, now, {
    update: async (change) => {
      await loaded();
      reports = change(reports);
      await cache.writeReports(reports);
      return reports;
    },
  });

  /**
   * Reports the change waiting at `path` as not synced, for `reason`, when
   * it starts to be: once, however often it is tried. Too large is the
   * only reason a change waits for here (a server failing takes the vault
   * offline, and a deletion refused does not wait), so a reported change
   * never needs reporting anew.
   */
  const reportUnsynced = (path: NotePath, reason: UnsyncedReason) =>
    void reportsKept.update((reported) =>
      reported.some((each) => each.path === path)
        ? { reported, events: [] }
        : {
            reported: [...reported, { path, reason: reason._tag }],
            events: [{ type: "unsynced", path, reason }],
          },
    );

  /**
   * Reports that the file at `path`, deleted here while the server could not
   * be reached, stayed there, as another device changed it. Told once, and
   * not kept as waiting: the deletion is not tried again.
   */
  const reportChangedElsewhere = (path: NotePath) =>
    void reportsKept.update((reported) => ({
      reported: reported.filter((each) => each.path !== path),
      events: [
        ...(reported.some((each) => each.path === path)
          ? [{ type: "resolved", path, how: "reasonChanged" } as const]
          : []),
        { type: "unsynced", path, reason: { _tag: "ChangedElsewhere" } },
      ],
    }));

  /** Who watches the vault (`watch`). */
  const watchers = new Set<(path: NotePath) => void>();
  /**
   * The files that sending the pending list left other than the app has
   * them, to tell the watchers of once it is done: those whose deletion was
   * dropped, as the change that kept them may have been pushed while the
   * deletion still hid them, and those that were merged.
   */
  const changedHere: NotePath[] = [];

  /** Reports the change at `path`, reported as not synced, as no longer waiting: sent, or deleted. */
  const reportResolved = (path: NotePath, how: "synced" | "deleted") =>
    void reportsKept.update((reported) =>
      reported.some((each) => each.path === path)
        ? {
            reported: reported.filter((each) => each.path !== path),
            events: [{ type: "resolved", path, how }],
          }
        : { reported, events: [] },
    );

  /** Sends the pending list in order, one change at a time; one run at once. */
  let sending: Promise<void> | undefined;
  const sendPending = (): Promise<void> => {
    if (sending !== undefined) return sending;
    sending = (async () => {
      await loaded();
      let sentAny = false;
      const operation = pending.length === 0 ? undefined : recorder.start("PendingSent");
      const asked = serverOf(operation?.id);
      const waiting = pending.length;
      let sentCount = 0;
      let refusedCount = 0;
      let conflictCopies = 0;
      for (;;) {
        const change = pending[0];
        if (change === undefined) break;
        const outcome = await sendOne(asked, change);
        if (outcome._tag === "stop") {
          if (outcome.tooLarge !== undefined && dropDeleted(change)) {
            sentAny = true;
            await savePending();
            continue;
          }
          if (outcome.tooLarge !== undefined && "text" in change) {
            const size = encodeUtf8(change.text).byteLength;
            reportUnsynced(change.path, { _tag: "TooLarge", size, limit: outcome.tooLarge });
          }
          const isFolder = change.type === "createFolder" || change.type === "removeFolder";
          operation?.end({
            outcome: "stopped",
            ...failureOf(outcome.why),
            waiting,
            sent: sentCount,
            refused: refusedCount,
            left: pending.length,
            conflictCopies,
            stoppedAt: isFolder ? folderPath(change.path) : fileAt(change.path),
          });
          return;
        }
        if (outcome.refused === true) refusedCount += 1;
        else sentCount += 1;
        if (outcome.copy !== undefined) {
          conflictCopies += 1;
          recorder.record({
            _tag: "ConflictCopyMade",
            operation: operation?.id,
            path: fileAt(change.path),
            copy: fileAt(outcome.copy.path),
          });
        }
        settle(change, outcome);
        if ("text" in change) reportResolved(change.path, "synced");
        if (change.type === "delete") reportResolved(change.path, "deleted");
        sentAny = true;
        await savePending();
      }
      operation?.end({
        outcome: "sent",
        waiting,
        sent: sentCount,
        refused: refusedCount,
        left: pending.length,
        conflictCopies,
      });
      if (sentAny) {
        await refresh(asked);
        notify();
      }
    })().finally(() => {
      sending = undefined;
      notify();
      for (const path of changedHere.splice(0)) for (const tell of watchers) tell(path);
    });
    notify();
    return sending;
  };

  /** Tries the server again; once it answers, the pending list goes. */
  const reconnect = async () => {
    await loaded();
    const refreshed = await refresh();
    if (refreshed._tag === "Err" && !online) {
      clearTimeout(retry);
      retry = setTimeout(() => void reconnect(), retryEvery);
    }
  };

  events?.addEventListener("offline", () => setOnline(false));
  events?.addEventListener("online", () => void reconnect());

  /** Waits a change; sends it at once when the server can be reached. */
  const enqueue = async (change: PendingChange) => {
    pending.push(change);
    await savePending();
    if (online) void sendPending();
  };

  /** Whether a change goes to the server now, rather than into the pending list. */
  const direct = () => online && pending.length === 0;

  // Every note's text -----------------------------------------------------

  let fetching: Promise<void> | undefined;
  /** Downloads, in batches, every note the cache lacks or holds an older version of. */
  const fetchAll = (): Promise<void> => {
    fetching ??= (async () => {
      cachedVersions ??= new Map(await cache.noteVersions());
      const have = cachedVersions;
      const wanted = (listed?.entries ?? []).flatMap((entry) =>
        entry.kind === "file" && isNote(entry.path) && have.get(entry.path) !== entry.version
          ? [entry.path]
          : [],
      );
      for (let start = 0; start < wanted.length; start += BATCH) {
        const read = reached(await server.readMany(wanted.slice(start, start + BATCH)));
        if (read._tag === "Err") return;
        await keepNotes(read.value);
      }
    })().finally(() => {
      fetching = undefined;
    });
    return fetching;
  };

  /** The version of the merged file being downloaded. */
  let fetchingMerged: ServerVersion | undefined;
  /**
   * Downloads the file that is merged (the tasks file) when the cache has
   * another version of it, so that it can be changed offline though it was
   * never opened here. With `read`, as batch reads give notes only.
   */
  const fetchMerged = async (): Promise<void> => {
    const entry = listed?.entries.find(({ path }) => mergerFor(path) !== undefined);
    if (entry?.kind !== "file" || fetchingMerged === entry.version) return;
    const { path, version: wanted } = entry;
    fetchingMerged = wanted;
    if ((await cache.readNote(path))?.version !== wanted) {
      const read = reached(await server.read(path));
      const text = read._tag === "Ok" ? decodeUtf8(read.value.content) : read;
      // One written or changed since is kept as it is now, not put back.
      if (read._tag === "Ok" && text._tag === "Ok") {
        const { version, hash } = read.value;
        if (isListedAt(listedByPath(), path, version)) {
          await keepNote({ path, text: text.value, version, hash });
        }
      }
    }
    if (fetchingMerged === wanted) fetchingMerged = undefined;
  };

  // The vault -------------------------------------------------------------

  const readFile = async (asked: ServerVault, path: NotePath) => {
    const read = reached(await asked.read(path));
    if (read._tag === "Ok") return read;
    return err(read.error._tag === "FileNotFound" ? read.error : accessFailed(read.error));
  };

  /** Where each note given by `readNote` was read from. */
  const noteFrom = new WeakMap<NoteFile, (typeof NOTE_SOURCES)[number]>();
  /** `file`, read from `source`. */
  const readFrom = (source: (typeof NOTE_SOURCES)[number], file: NoteFile) => {
    noteFrom.set(file, source);
    return ok(file);
  };

  /** The note at `path` as the cache holds it, for when the server cannot be reached. */
  const cachedNote = async (path: NotePath) => {
    if (listed !== undefined && localEntries().get(path)?.kind !== "file") {
      return err(new FileNotFound(path));
    }
    const note = await cache.readNote(path);
    return note === undefined
      ? err(new VaultAccessFailed(new Offline()))
      : readFrom("cache", {
          text: note.text,
          version: versionOf(shownVersion(path, note.version)),
        });
  };

  /**
   * Whether a write over `expected` can wait although the file list has a
   * newer version: the file is merged once sent, and `expected` is the last
   * this device has, as the connection went before the newer one came.
   */
  const mergesFrom = async (path: NotePath, expected: FileVersion): Promise<boolean> =>
    mergerFor(path) !== undefined &&
    (await cache.readNote(path))?.version === serverVersion(path, expected.token);

  /** Where to follow the change log from: where the file list is, listed first if need be. */
  const followFrom = async (): Promise<Cursor | undefined> => {
    await loaded();
    if (listed === undefined) await refresh();
    return listed?.cursor;
  };

  /** The file list as the server last gave it, by path. */
  const listedByPath = (): Map<NotePath, ListEntry> =>
    new Map((listed?.entries ?? []).map((entry) => [entry.path, entry]));

  const watch = (onChange: (path: NotePath) => void): Unsubscribe => {
    let stopped = false;
    watchers.add(onChange);
    let unfollow: Unsubscribe | undefined;
    /**
     * The server no longer knows the cursor: list the vault from scratch,
     * tell of every path that differs from the list held, and follow again.
     */
    const relist = async () => {
      const before = listedByPath();
      listed = undefined;
      const cursor = await followFrom();
      if (stopped) return;
      const after = listedByPath();
      for (const path of new Set([...before.keys(), ...after.keys()])) {
        const was = before.get(path);
        const is = after.get(path);
        const same =
          was?.kind === is?.kind &&
          (was?.kind !== "file" || is?.kind !== "file" || was.version === is.version);
        if (!same) onChange(path);
      }
      follow(cursor);
    };
    const follow = (cursor: Cursor | undefined) => {
      // Not listed: the vault cannot be reached now, and coming back lists it again.
      if (stopped || cursor === undefined) return;
      unfollow = followChanges(
        server,
        cursor,
        (changes) =>
          void Promise.allSettled([...onTheirWay]).then(() => {
            if (stopped) return;
            for (const event of changes.changes) {
              const version = versionGiven(event);
              if (version !== undefined && ours.delete(version)) continue;
              const key = unversionedKeyOf(event);
              const mine = key === undefined ? undefined : ownUnversioned.get(key);
              if (key !== undefined && mine !== undefined) {
                // The folders a move made come before it; those it did not make never come.
                ownUnversioned.delete(key);
                for (const folder of mine) ownUnversioned.delete(folder);
                continue;
              }
              for (const path of pathsOf(event)) onChange(path);
            }
          }),
        {
          wait: options.reconnectWait ?? backOff,
          failed: (error) => {
            if (error._tag === "CursorExpired" && !stopped) void relist();
          },
        },
      );
    };
    void followFrom().then(follow);
    return () => {
      stopped = true;
      watchers.delete(onChange);
      unfollow?.();
    };
  };

  /**
   * Moves on the server, on its way like a write: what it logs (the folders
   * it makes, the move, the notes it rewrites) is this device's own.
   */
  const move = async (asked: ServerVault, from: NotePath, to: NotePath, how: MoveOptions) => {
    const key = moveKey(from, to);
    const folders = foldersAbove(to).map(folderKey);
    ownUnversioned.set(key, folders);
    for (const folder of folders) ownUnversioned.set(folder, []);
    const moved = reached(
      await track(
        asked.move(from, to, how).then((result) => {
          if (result._tag === "Ok") for (const note of result.value.rewritten) wrote(note.version);
          return result;
        }),
      ),
    );
    if (moved._tag === "Err") {
      // Nothing was logged: nothing comes back.
      for (const each of [key, ...folders]) ownUnversioned.delete(each);
      return err(moveError(moved.error));
    }
    return moved;
  };

  /** The vault, its requests made through `asked`. */
  const vaultAsking = (asked: ServerVault): Vault => {
    const vault: Vault = {
      name,
      listTree: async () => {
        await loaded();
        if (online && pending.length > 0) await sendPending();
        const refreshed = await refresh(asked);
        if (refreshed._tag === "Err") {
          const offlineWithList = unreachableServer(refreshed.error) && listed !== undefined;
          if (!offlineWithList) return err(accessFailed(refreshed.error));
        }
        return ok(
          treeOf(
            [...localEntries().values()].map((entry) =>
              entry.kind === "file"
                ? { ...entry, version: shownVersion(entry.path, entry.version) }
                : entry,
            ),
          ),
        );
      },
      readNote: async (path) => {
        await loaded();
        const waiting = lastWaitingAt(path);
        if (waiting?.type === "delete") return err(new FileNotFound(path));
        if (waiting !== undefined && "text" in waiting) {
          return readFrom("waiting", { text: waiting.text, version: versionOf(waiting.token) });
        }
        const read = await asked.read(path);
        reached(read);
        if (read._tag === "Err") {
          if (unreachableServer(read.error)) return cachedNote(path);
          return err(read.error._tag === "FileNotFound" ? read.error : accessFailed(read.error));
        }
        const text = decodeUtf8(read.value.content);
        if (text._tag === "Err") return err(new NotUtf8(path));
        const { version, hash } = read.value;
        await keepNote({ path, text: text.value, version, hash });
        return readFrom("server", {
          text: text.value,
          version: versionOf(shownVersion(path, version)),
        });
      },
      readBytes: async (path) => {
        const read = await readFile(asked, path);
        return read._tag === "Err" ? read : ok(read.value.content);
      },
      writeNote: async (path, text, expected) => {
        // Over the limit, the server would refuse it, now or once sent: it never waits.
        const limit = exceededLimit(path, encodeUtf8(text), limits);
        if (limit !== undefined) return err(new NoteTooLarge(path, limit));
        await loaded();
        if (direct()) {
          const written = reached(
            await ownWrite(asked, path, text, serverVersion(path, expected.token)),
          );
          if (written._tag === "Ok") {
            const { version, hash } = written.value;
            listedNow({ kind: "file", path, ...written.value });
            sentAs.delete(path);
            await keepNote({ path, text, version, hash });
            return ok(writtenVersion(written.value));
          }
          if (!unreachableServer(written.error)) return err(writeError(written.error));
          await noAnswer(path, text);
        }
        const mergedLater = await mergesFrom(path, expected);
        const current = localVersion(path);
        if (current === undefined) return err(new FileNotFound(path));
        if (current !== expected.token && !(mergedLater && waitingAt(path) === undefined)) {
          return err(new ChangedOutside(path));
        }
        const token = `offline-${crypto.randomUUID()}`;
        const modifiedAt = now().getTime();
        const waiting = waitingAt(path);
        if (waiting !== undefined) {
          pending[pending.indexOf(waiting)] = { ...waiting, text, token, modifiedAt };
          await savePending();
          if (online) void sendPending();
        } else {
          await enqueue({
            type: "write",
            path,
            text,
            base: serverVersion(path, expected.token),
            token,
            modifiedAt,
          });
        }
        return ok(versionOf(token));
      },
      createNote: async (path, text, { conflictOf } = {}) => {
        await loaded();
        if (direct()) {
          const created = reached(
            await ownCreate(
              asked,
              path,
              encodeUtf8(text),
              conflictOf === undefined ? {} : { conflictOf },
            ),
          );
          if (created._tag === "Ok") {
            const { version, hash } = created.value;
            listedNow({ kind: "file", path, ...created.value });
            await keepNote({ path, text, version, hash });
            return ok(writtenVersion(created.value));
          }
          if (!unreachableServer(created.error)) return err(createError(created.error));
          await noAnswer(path, text);
        }
        const entries = localEntries();
        if (entries.has(path)) return err(new AlreadyExists(path));
        if (foldersAbove(path).some((folder) => entries.get(folder)?.kind === "file")) {
          return err(new FileNotFound(path));
        }
        const token = `offline-${crypto.randomUUID()}`;
        const modifiedAt = now().getTime();
        await enqueue(
          conflictOf === undefined
            ? { type: "create", path, text, token, modifiedAt }
            : { type: "create", path, text, token, modifiedAt, conflictOf },
        );
        return ok(versionOf(token));
      },
      createFile: async (path, bytes) => {
        // Text goes the way a new note does when the server cannot be reached,
        // offline too; other bytes only while the server is there, as the
        // waiting list keeps text only.
        const text = decodeUtf8(bytes);
        await loaded();
        if (direct()) {
          // A server failing on this one file fails only the file; the vault stays online.
          const created = reached(await ownCreate(asked, path, bytes), "file");
          if (created._tag === "Ok") {
            const { version, hash } = created.value;
            listedNow({ kind: "file", path, ...created.value });
            if (text._tag === "Ok") await keepNote({ path, text: text.value, version, hash });
            return ok(versionOf(version));
          }
          if (!unreachableServer(created.error, "file")) {
            return err(createFileError(created.error));
          }
        }
        if (text._tag === "Ok") return vault.createNote(path, text.value);
        return err(new VaultAccessFailed(new Offline()));
      },

      readVersion: async (path) => {
        await loaded();
        const refreshed = await refresh(asked);
        if (
          refreshed._tag === "Err" &&
          !(unreachableServer(refreshed.error) && listed !== undefined)
        ) {
          return err(accessFailed(refreshed.error));
        }
        const version = localVersion(path);
        return version === undefined ? err(new FileNotFound(path)) : ok(versionOf(version));
      },
      moveFile: async (from, to, expected) => {
        const moved = await move(asked, from, to, { links: "keep", expected: expected.token });
        return moved._tag === "Err" ? moved : ok(undefined);
      },
      createFolder: async (path) => {
        await loaded();
        if (direct()) {
          const created = reached(await asked.createFolder(path));
          if (created._tag === "Ok") {
            listedNow({ kind: "folder", path });
            return ok(undefined);
          }
          if (!unreachableServer(created.error)) return err(createError(created.error));
        }
        const entries = localEntries();
        if (entries.has(path)) return err(new AlreadyExists(path));
        if (foldersAbove(path).some((folder) => entries.get(folder)?.kind === "file")) {
          return err(new FileNotFound(path));
        }
        await enqueue({ type: "createFolder", path });
        return ok(undefined);
      },
      removeEmptyFolder: async (path) => {
        await loaded();
        if (direct()) {
          const removed = reached(await asked.deleteFolder(path));
          if (removed._tag === "Ok") {
            unlistedNow(path);
            return ok(undefined);
          }
          const error = removed.error;
          if (error instanceof FolderNotEmpty || error instanceof FileNotFound) return err(error);
          if (!unreachableServer(error)) return err(accessFailed(error));
        }
        const entries = localEntries();
        if (entries.get(path)?.kind !== "folder") return err(new FileNotFound(path));
        if ([...entries.keys()].some((each) => each !== path && isWithin(each, path))) {
          return err(new FolderNotEmpty(path));
        }
        await enqueue({ type: "removeFolder", path });
        return ok(undefined);
      },
    };
    return vault;
  };

  /** Whether `version` of the note at `path` is the one the file list has. */
  const isListedAt = (
    entries: ReadonlyMap<NotePath, ListEntry>,
    path: NotePath,
    version: ServerVersion,
  ): boolean => {
    const entry = entries.get(path);
    return entry?.kind === "file" && entry.version === version;
  };

  const readMany: ExtendedCapabilities["readMany"] = async (paths) => {
    await loaded();
    const asRead = ({ path, text, version }: Omit<CachedNote, "hash">): BatchNote => ({
      path,
      text,
      version: versionOf(shownVersion(path, version)),
    });
    const notes: BatchNote[] = [];
    const wanted: NotePath[] = [];
    /** The notes held at another version than the one listed, by path. */
    const older = new Map<NotePath, CachedNote>();
    const entries = listedByPath();
    await Promise.all(
      paths.map(async (path) => {
        const waiting = lastWaitingAt(path);
        if (waiting?.type === "delete") return;
        if (waiting !== undefined && "text" in waiting) {
          notes.push({ path, text: waiting.text, version: versionOf(waiting.token) });
          return;
        }
        const held = await cache.readNote(path);
        if (held !== undefined && isListedAt(entries, path, held.version)) {
          notes.push(asRead(held));
          return;
        }
        if (held !== undefined) older.set(path, held);
        wanted.push(path);
      }),
    );
    if (wanted.length === 0) return ok({ notes, notDownloaded: [] });
    if (online) {
      const read = reached(await server.readMany(wanted));
      if (read._tag === "Ok") {
        // One written or changed since the answer was made is kept as it is now, not put back.
        const current = listedByPath();
        await keepNotes(read.value.filter((note) => isListedAt(current, note.path, note.version)));
        return ok({ notes: [...notes, ...read.value.map(asRead)], notDownloaded: [] });
      }
      if (!unreachableServer(read.error)) return err(accessFailed(read.error));
    }
    return ok({
      notes: [...notes, ...[...older.values()].map(asRead)],
      notDownloaded: wanted.filter((path) => !older.has(path)),
    });
  };

  /** A server that fails on one image (its quota is used up) is still there for the rest of the vault. */
  const thumbnail: ExtendedCapabilities["thumbnail"] = async (path) => {
    if (!online) return err(new VaultAccessFailed(new Offline()));
    const made = reached(await server.thumbnail(path), "file");
    if (made._tag === "Ok") return made;
    const { error } = made;
    return err(
      error._tag === "NoThumbnail" || error._tag === "FileNotFound" ? error : accessFailed(error),
    );
  };

  const trashFile = async (
    asked: ServerVault,
    path: NotePath,
    expected: FileVersion,
  ): AsyncResult<void, ChangedOutside | FileNotFound | VaultAccessFailed> => {
    await loaded();
    if (direct()) {
      const deleted = await deleteOnServer(asked, path, serverVersion(path, expected.token));
      if (deleted._tag === "Ok") return deleted;
      if (!unreachableServer(deleted.error)) return err(refusal(deleted.error));
    }
    const current = localVersion(path);
    if (current === undefined) return err(new FileNotFound(path));
    if (current !== expected.token) return err(new ChangedOutside(path));
    // A write or create waiting goes first, so the trash holds what was written last.
    await enqueue({ type: "delete", path, base: serverVersion(path, expected.token) });
    return ok(undefined);
  };

  const remote: RemoteStatus = {
    online: () => online,
    pending: () => pending.length,
    syncing: () => sending !== undefined || refreshing > 0,
    lastSynced: () => lastSynced,
    server: options.server,
    ...(options.vaultId === undefined ? {} : { vaultId: options.vaultId }),
    hashes: () =>
      new Map(
        [...localEntries().values()].flatMap((entry): [NotePath, string][] =>
          // A change waiting to be sent has no hash yet.
          entry.kind === "file" && entry.hash !== "" ? [[entry.path, entry.hash]] : [],
        ),
      ),
    offlineAccess: () => offlineAccess,
    setOfflineAccess: (access) => {
      if (access === offlineAccess) return;
      offlineAccess = access;
      options.offlineAccess?.write(access);
      notify();
      if (access === "browser") void loaded().then(fetchAll);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ...(options.syncToFolder === undefined ? {} : { syncToFolder: options.syncToFolder }),
    activity: (query) => server.activity(query),
    report: (event) => void reportsKept.report(event),
    noteFrom: (file) => noteFrom.get(file),
    ...(serverFor === undefined
      ? {}
      : { inOperation: (operation) => adapterAsking(serverFor(operation)) }),
  };

  /** Offline, a move by the server waits for the connection too. */
  const offlineMove = () => err(new VaultAccessFailed(new Offline()));
  /**
   * The vault with its capabilities, the requests of its operations made
   * through `asked`. All of them are one vault: the file list, the pending
   * list and what this device wrote are kept once, above.
   */
  const adapterAsking = (asked: ServerVault): SyncedAdapter => {
    const vault = vaultAsking(asked);
    return {
      vault: {
        ...vault,
        // Renaming and moving wait for the connection (ADR 0011).
        moveFile: async (from, to, expected) =>
          online ? vault.moveFile(from, to, expected) : offlineMove(),
        remote,
      },
      capabilities: {
        // Search and history go to the server as they are; no UI uses them yet (M3).
        ...serverCapabilities(asked),
        watch,
        readMany,
        thumbnail,
        trashFile: (path, expected) => trashFile(asked, path, expected),
        moveFolder: async (from, to) => {
          if (!online) return offlineMove();
          const moved = await move(asked, from, to, { links: "keep" });
          return moved._tag === "Err" ? moved : ok(undefined);
        },
        renameWithLinks: async (from, to, beforeMove) => {
          if (!online) return offlineMove();
          await beforeMove?.();
          const moved = await move(asked, from, to, { links: "rewrite" });
          return moved._tag === "Err"
            ? moved
            : ok({ rewritten: moved.value.rewritten.map((note) => note.path) });
        },
      },
    };
  };
  return adapterAsking(server);
};
