// The Local Copy (本機副本): a vault on a Kushi server kept as real files in
// a folder on this computer, which Obsidian and git can open too. Kushi
// reads and writes the folder as in local mode, and runs the CLI's sync
// engine (`syncMirror`) between the folder and the server while it is open:
// as it opens, to catch up on what changed while it was closed; after each
// change made in Kushi (of one file, only that file, with `syncFiles`); as
// the server pushes what other devices change (of one file, only that file,
// with `receiveChanges`); and when another program (Obsidian, say) changes
// the folder, found by looking at it now and then and on coming back to Kushi.
// Coming back also has the server followed anew (`followAnew`), as its
// connection may have died without a word.
// The binding and the sync state live in the folder's `.kushi/local/`, in the
// CLI's format, so `kushi sync --watch` can take over (ADR 0013).
//
// Renaming and moving are the server's to do, links rewritten there, as when
// it is read and written directly: what is unsent goes first, and then the
// folder follows (`local-copy-rename.ts`). Offline they wait (ADR 0011).
//
// Until the first download is done, a note not yet in the folder is read
// from the server, and written there too; the sync brings it down after.
import {
  AlreadyExists,
  ChangedOutside,
  FileNotFound,
  isInDotEntry,
  isInTrash,
  isNote,
  isWithin,
  movedAlong,
  nameOf,
  type NoteFile,
  type NotePath,
  NoteTooLarge,
  NotUtf8,
  parseNotePath,
  type Vault,
  VaultAccessFailed,
  type VaultEntry,
  type VaultFile,
  type WrittenVersion,
} from "@kushi/core/core/vault/index.ts";
import {
  type AsyncResult,
  err,
  fail,
  gen,
  mapError,
  match,
  ok,
  type Result,
} from "@kushi/core/lib/result/index.ts";
import { sha256Hex } from "@kushi/core/lib/sha256/index.ts";
import { decodeUtf8, encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { linkNamesIn, type MovePlan } from "@kushi/core/editor/core/index.ts";
import {
  type Changes,
  type Cursor,
  filesBehind,
  followChanges,
  forgetSent,
  type ContentHash,
  type LocalFolder,
  type LocalFolderFailed,
  type MirrorError,
  type LoggedFullSyncReason,
  type MirrorReport,
  namesAMoveChanges,
  nextRetryDelay,
  noSentChanges,
  noSyncLog,
  planServerMove,
  receiveChanges,
  redoRelinks,
  type Relinked,
  type RequestError,
  type RewrittenNote,
  type ServerFile,
  type ServerMoveError,
  type ServerVault,
  type ServerVersion,
  settleSent,
  syncFiles,
  syncMirror,
  type SyncLog,
  type SyncRun,
  type SyncTrigger,
  type TooLarge,
  type Unsubscribe,
  type UnsyncedFile,
  type VaultAdapter,
  type VersionConflict,
  withModifiedAt,
} from "@kushi/core/sync/index.ts";
import { EMPTY_LOCAL_SYNC_STATE, type LocalSyncState } from "@kushi/core/sync/local-state.ts";
import type { DiagnosticId } from "@kushi/core/sync/diagnostics/index.ts";
import type { HashCache } from "@kushi/core/sync/hash-cache.ts";
import {
  type FileSystemLocalFolder,
  openFileSystemLocalFolder,
} from "./file-system-local-folder.ts";
import { fileSystemVault, unchangedSince } from "./file-system-vault.ts";
import { type DeviceSetting, type EntryInTree, Offline, treeOf } from "./kushi-server-vault.ts";
import { reportQueue } from "./report-queue.ts";
import { readHashCache, readSyncState, writeSyncState } from "./local-copy-folder.ts";
import {
  canHoldName,
  createRenamedNotes,
  type FolderMove,
  hashesAfterMove,
  moveInFolder,
  nfc,
  rewriteInFolder,
  spelledAs,
  stateAfterMove,
} from "./local-copy-rename.ts";
import { type FolderLooks, folderLooks } from "./local-copy-looks.ts";
import {
  type FolderSnapshot,
  leftBySync,
  snapshotOf,
  syncedBetween,
} from "./local-copy-snapshot.ts";
import {
  LARGE_BATCH,
  type OfflineAccess,
  type Progress,
  type RemoteStatus,
  type RemoteVault,
} from "./remote-vault.ts";

export type LocalCopyOptions = {
  /** The vault's name, as the server has it. */
  readonly name: string;
  /** The vault's ID on the server. */
  readonly vaultId: string;
  /** The folder on this computer, allowed to read and write. */
  readonly folder: FileSystemDirectoryHandle;
  /** The vault on the server. */
  readonly server: ServerVault;
  /** The server's origin, which the sync status shows. */
  readonly origin: string;
  /** 離線存取 on this device, `folder` while the vault syncs to the folder. */
  readonly offlineAccess: DeviceSetting<OfflineAccess>;
  /** Told each time a sync finishes, for the vault list's 「X 分鐘前同步」. */
  readonly synced?: (at: Date) => void;
  /** Whether the first sync uploads the folder's files into an empty vault, as the top bar says. */
  readonly uploading?: boolean;
  /** How long after a change made in Kushi the sync starts (ms); 500 by default. */
  readonly syncDelay?: number;
  /**
   * How long after one look at the folder for changes made outside Kushi, by
   * Obsidian say, the next comes (ms); 10 s by default, as `kushi sync
   * --watch`, and longer when a look takes long (`nextLookDelay`).
   */
  readonly lookEvery?: number;
  /**
   * How long to wait, the server unreachable, before syncing again (ms).
   * Files the server failed on are tried again as `nextRetryDelay` says.
   */
  readonly retryEvery?: number;
  /** The time now, which names conflict copies. */
  readonly now?: () => Date;
  /**
   * Runs one sync alone: by default under a Web Lock named after the vault,
   * shared by every tab, so two never write the folder's state at once.
   */
  readonly exclusively?: <T>(sync: () => Promise<T>) => Promise<T>;
  /** Where the browser says it went offline or online; `window` by default. */
  readonly events?: EventTarget;
  /**
   * Stops syncing to the folder for good (停止同步), once the sync here has
   * stopped: what it gives is the vault as it opens from then on.
   */
  readonly stopSync?: NonNullable<RemoteStatus["stopSync"]>;
  /** Records how the syncs go, in the Diagnostic Log (診斷紀錄); nowhere by default. */
  readonly log?: SyncLog;
  /** `server`, whose requests are part of the operation with this ID in the Diagnostic Log. */
  readonly serverFor?: (operation: DiagnosticId) => ServerVault;
};

/**
 * How long after the person comes back to Kushi the server is followed anew
 * (ms): the browser may say it twice in a row, by `focus` and by
 * `visibilitychange`.
 */
const COMING_BACK = 100;

/** How long to wait before following the server again after the connection dropped. */
const backOff = (attempt: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, Math.min(1000 * 2 ** attempt, 60_000)));

// A request to the server that failed, in the vault's terms ------------------

/** The server could not be used: not signed in, refused, too old or new, or out of reach. */
const accessFailed = (error: RequestError) => new VaultAccessFailed(error);

const REQUEST_FAILED = {
  Unauthenticated: accessFailed,
  Forbidden: accessFailed,
  IncompatibleApiVersion: accessFailed,
  ServerUnreachable: accessFailed,
  ServerFailed: accessFailed,
} as const;

/** Reading a note from the server failed: it is not there, or the server could not be used. */
const readFailed = (error: FileNotFound | RequestError): FileNotFound | VaultAccessFailed =>
  match<FileNotFound | RequestError, FileNotFound | VaultAccessFailed>(error, {
    FileNotFound: (notFound) => notFound,
    ...REQUEST_FAILED,
  });

/**
 * Writing the note at `path` on the server failed; changed there since it
 * was read, it changed outside; over the server's limit, it is too large.
 */
const writeFailed = (
  path: NotePath,
  error: VersionConflict | FileNotFound | TooLarge | RequestError,
): ChangedOutside | FileNotFound | NoteTooLarge | VaultAccessFailed =>
  match<
    VersionConflict | FileNotFound | TooLarge | RequestError,
    ChangedOutside | FileNotFound | NoteTooLarge | VaultAccessFailed
  >(error, {
    VersionConflict: () => new ChangedOutside(path),
    FileNotFound: (notFound) => notFound,
    // Only notes are written: too large is over the note's limit.
    TooLarge: (tooLarge) => new NoteTooLarge(path, tooLarge.limit),
    ...REQUEST_FAILED,
  });

/** Deleting the file at `path` on the server failed; changed there since it was read, it changed outside. */
const deleteFailed = (
  path: NotePath,
  error: VersionConflict | FileNotFound | RequestError,
): ChangedOutside | FileNotFound | VaultAccessFailed =>
  match<
    VersionConflict | FileNotFound | RequestError,
    ChangedOutside | FileNotFound | VaultAccessFailed
  >(error, {
    VersionConflict: () => new ChangedOutside(path),
    FileNotFound: (notFound) => notFound,
    ...REQUEST_FAILED,
  });

/** Moving `from` on the server failed. */
const moveFailed = (
  from: NotePath,
  error: VersionConflict | AlreadyExists | FileNotFound | RequestError,
): ServerMoveError =>
  match<VersionConflict | AlreadyExists | FileNotFound | RequestError, ServerMoveError>(error, {
    VersionConflict: () => new ChangedOutside(from),
    AlreadyExists: (taken) => taken,
    FileNotFound: (notFound) => notFound,
    ...REQUEST_FAILED,
  });

/**
 * What is to be renamed is not all on the server, or a note linking to it
 * has changes that are not: the server cannot rename it, nor rewrite those
 * links, so nothing is renamed.
 */
export class NotOnServer {
  readonly _tag = "NotOnServer";
  constructor(readonly path: NotePath) {}
}

/** Every path in `entries`, nested, as a flat list. */
const flatten = (entries: readonly VaultEntry[]): EntryInTree[] =>
  entries.flatMap((entry): EntryInTree[] =>
    entry.kind === "folder"
      ? [{ kind: "folder", path: entry.path }, ...flatten(entry.children)]
      : [
          {
            kind: "file",
            path: entry.path,
            ...(entry.version === undefined ? {} : { version: entry.version.token }),
            ...withModifiedAt(entry.modifiedAt),
          },
        ],
  );

/** The paths a sync sent from the folder that Kushi did not change itself: changed outside. */
const changedOutside = (report: MirrorReport, sent: ReadonlyMap<string, number>): string[] =>
  [
    ...report.uploaded,
    ...report.deletedOnServer,
    ...report.movedOnServer.flatMap((moved) => [moved.from, moved.to]),
  ].filter((path) => !sent.has(path));

/** The paths a sync changed in the folder, which Kushi shows anew. */
const changedHere = (report: MirrorReport): string[] => [
  ...report.downloaded,
  ...report.deletedLocally,
  ...report.conflictCopies,
  ...report.movedLocally.flatMap((moved) => [moved.from, moved.to]),
];

/**
 * The vault `name` on a Kushi server, synced to `folder`. Its capabilities
 * are those of local mode plus `watch`, what a sync brings into the folder
 * told as a change made elsewhere, and `renameWithLinks`, done on the server.
 */
export const localCopyAdapter = (
  options: LocalCopyOptions,
): VaultAdapter & { readonly vault: RemoteVault } => {
  const { folder, server, log = noSyncLog } = options;
  /** The server as the sync `run` asks it: the same, its requests told as part of that sync. */
  const serverOf = ({ id }: SyncRun): ServerVault =>
    id === undefined ? server : (options.serverFor?.(id) ?? server);
  const files = fileSystemVault(folder);
  const now = options.now ?? (() => new Date());
  const syncDelay = options.syncDelay ?? 500;
  const retryEvery = options.retryEvery ?? 15_000;
  const lookEvery = options.lookEvery ?? 10_000;
  const events = options.events ?? (typeof window === "undefined" ? undefined : window);
  /** Names this Local Copy among the browser's tabs, for its locks and the channel. */
  const sharedName = `kushi-local-copy ${options.origin} ${options.vaultId}`;
  const exclusively =
    options.exclusively ??
    (<T>(run: () => Promise<T>): Promise<T> => navigator.locks.request(sharedName, run));
  /** Runs `run` alone, without waiting for a look at the folder: one going on, in any tab, is given up. */
  const takeTurn = <T>(run: () => Promise<T>): Promise<T> => {
    looks.giveWay();
    return exclusively(run);
  };
  /**
   * The sync state once `.kushi/local/` is deleted (停止同步), kept in memory
   * so that nothing makes it again; undefined while the folder has it. Set
   * and read under the lock.
   */
  let detached: LocalSyncState | undefined;
  /** Changes the folder's sync state with `change`, alone; undefined when it cannot be read or written. */
  const updateState = (change: (state: LocalSyncState) => LocalSyncState) =>
    takeTurn(async () => {
      if (detached !== undefined) {
        detached = change(detached);
        return detached;
      }
      const read = await readSyncState(folder);
      if (read._tag === "Err") return undefined;
      const next = change(read.value);
      const written = await writeSyncState(folder, next);
      return written._tag === "Err" ? undefined : next;
    });

  // Reports such as an import's result are kept with the folder's sync state,
  // which each sync sends what is left of: after a reload, or once back online.
  const reportsKept = reportQueue(server, now, {
    update: async (change) =>
      (await updateState((kept) => ({ ...kept, reports: change(kept.reports) })))?.reports,
  });

  let online = true;
  let syncing = false;
  let lastSynced: Date | undefined;
  /** How far the first download has gone, while it goes on. */
  let progress: Progress | undefined;
  /** How far a sync after the first has gone, while it goes on. */
  let transfer: Progress | undefined;
  /** Whether the folder has not yet held every file: notes not in it are read from the server. */
  let downloading = true;
  /** Paths changed in Kushi and not yet synced (待送), each with which change was its last. */
  const dirty = new Map<NotePath, number>();
  let lastChange = 0;
  /**
   * Those of `dirty` (NFC) whose last change was Kushi deleting the file, with
   * where in `.trash/` it went: any other file gone may have moved.
   */
  const trashed = new Map<string, NotePath>();
  /** Drops from `dirty` those of `sent`, as it was when a sync began, not changed again since. */
  const noLongerDirty = (sent: ReadonlyMap<NotePath, number>) => {
    for (const [path, change] of sent) {
      if (dirty.get(path) !== change) continue;
      dirty.delete(path);
      trashed.delete(nfc(path));
    }
  };
  /** Where each file moved in Kushi and not yet synced was at the last sync. */
  const movedFrom = new Map<NotePath, NotePath>();
  /** The versions on the server of the notes read from it, not yet in the folder. */
  const fromServer = new Map<NotePath, ServerVersion>();
  /** The files the last sync left unsynced (沒同步的檔案). */
  let unsynced: readonly UnsyncedFile[] = [];
  /** How long the files the server failed on wait to be tried again, and until when. */
  let retryDelay: number | undefined;
  let retryAt: Date | undefined;

  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const watchers = new Set<(path: NotePath) => void>();
  const tell = (paths: readonly string[]) => {
    for (const raw of paths) {
      const path = parseNotePath(raw);
      if (path._tag === "Err") continue;
      for (const watcher of watchers) watcher(path.value);
    }
  };

  // The sync -----------------------------------------------------------------

  let local: Promise<Result<FileSystemLocalFolder, LocalFolderFailed>> | undefined;
  let state: Promise<Result<LocalSyncState, LocalFolderFailed>> | undefined;
  /** The sync running now; another asked for meanwhile runs after it. */
  let running: Promise<void> | undefined;
  let again = false;
  /**
   * Whether the next sync is a full one. Until it gets through: one that
   * failed is owed, whatever is synced by itself meanwhile. The first is
   * full, and has the server followed.
   */
  let fullOwed = true;
  /** What asked for the syncs no run has begun to answer yet, for the Diagnostic Log only. */
  const asking = new Set<SyncTrigger>();
  /** Why the full sync asked for is not of single files, where that is known, for the same. */
  let fullSyncReason: LoggedFullSyncReason | undefined;
  const beginFull = (run: SyncRun) => {
    run.begin({ scope: "full", triggers: asking, fullSyncReason });
    asking.clear();
    fullSyncReason = undefined;
  };
  /** When the next full sync is due, and when what Kushi changed is to go. */
  let timer: ReturnType<typeof setTimeout> | undefined;
  let changedTimer: ReturnType<typeof setTimeout> | undefined;
  const clearChangedTimer = () => {
    clearTimeout(changedTimer);
    changedTimer = undefined;
  };
  /** The versions on the server of the files both sides hold; only in memory. */
  let known = new Map<string, ServerFile>();
  /** What was sent and the folder's sync state does not hold: only in memory, and only this tab's. */
  const sentUnkept = noSentChanges();
  let following: Unsubscribe | undefined;
  /** Where to follow the server from anew: every change before it was handed on, or synced in full. */
  let followedTo: Cursor | undefined;
  /** Whether syncing is stopped (停止同步): nothing syncs, nor looks at the folder, from then on. */
  let stopped = false;
  /** What one full sync brought: the engine's report, and the paths Kushi had changed. */
  type Synced = {
    readonly report: MirrorReport;
    readonly sent: ReadonlyMap<string, number>;
  };

  /**
   * What the last sync knew: the files both sides held, their modification
   * times and hashes. Kept here, as reading them from the folder while a
   * sync replaces the files can find them missing.
   */
  let lastSync: Pick<LocalSyncState, "base" | "modifiedAt"> & { readonly hashes: HashCache } = {
    ...EMPTY_LOCAL_SYNC_STATE,
    hashes: new Map(),
  };
  /** Whether no sync has left anything on both sides yet, as before the first is done. */
  const nothingSynced = ({ base }: Pick<LocalSyncState, "base">): boolean =>
    Object.keys(base.files).length === 0 && base.folders.length === 0;
  /** Done once what the folder kept of its last sync, before Kushi opened it, is in `lastSync`. */
  const recalled = (async () => {
    const [kept, hashes] = await Promise.all([readSyncState(folder), readHashCache(folder)]);
    if (kept._tag !== "Ok") return;
    lastSync = { ...kept.value, hashes };
    // Synced before: the folder held every file then.
    if (downloading && !nothingSynced(lastSync)) {
      downloading = false;
      notify();
    }
  })();

  /** Takes off the files left unsynced those `kept` tells another tab, or the CLI, has dealt with since. */
  const dropResolved = ({ reports }: LocalSyncState) => {
    const left = new Set(reports.reported.map((file) => file.path));
    const still = unsynced.filter((file) => left.has(file.path));
    if (still.length === unsynced.length) return;
    unsynced = still;
    notify();
  };

  /**
   * Takes in what another tab, or the CLI, synced since this one last knew,
   * from the sync state the folder has now: shown here, and not taken for a
   * change made outside Kushi. Runs under the lock.
   */
  const catchUp = async (kept: LocalSyncState): Promise<void> => {
    // Never synced, or stopped elsewhere (停止同步): nothing was taken in.
    if (kept.cursor === undefined) return;
    dropResolved(kept);
    const paths = syncedBetween(lastSync, kept);
    if (paths.length === 0) return;
    lastSync = { ...kept, hashes: await readHashCache(folder) };
    // Made again there, a file has another version, even with the same content.
    for (const path of paths) if (kept.base.files[path] === undefined) known.delete(path);
    forgetSent(sentUnkept, paths);
    looks.leftSynced(kept.base, paths);
    tell(paths);
  };

  /**
   * Keeps `next` as what the last sync left, in the folder, where it was
   * `kept`, and then here, with the hashes `hashes` gives once it is there.
   */
  const keep = (
    kept: LocalSyncState,
    next: LocalSyncState,
    hashes: () => Promise<HashCache>,
  ): AsyncResult<void, LocalFolderFailed> =>
    gen(async function* () {
      if (next !== kept) yield* await writeSyncState(folder, next);
      state = Promise.resolve(ok(next));
      lastSync = { ...next, hashes: await hashes() };
    });

  /** Syncs everything, both sides listed, told of by `run`. Runs under the lock. */
  const syncOnce = (run: SyncRun): AsyncResult<Synced, MirrorError> =>
    run.until(
      gen(async function* () {
        beginFull(run);
        run.step("readState");
        // It takes in all that was asked for before.
        fullOwed = false;
        clearTimeout(timer);
        clearChangedTimer();
        await recalled;
        local ??= openFileSystemLocalFolder(folder);
        // Read again each time: another tab, or `kushi sync`, may have synced meanwhile.
        state = readSyncState(folder);
        const opened = yield* await local;
        const kept = yield* await state;
        const { base, reports, unsentConflictCopies } = kept;
        await catchUp(kept);
        const first = nothingSynced({ base });
        if (!first && downloading) {
          downloading = false;
          notify();
        }
        const sent: ReadonlyMap<NotePath, number> = new Map(dirty);
        run.step("listFolder");
        const before = await snapshotOf({ ...opened, list: run.folder(opened).list });
        const report = yield* await syncMirror({
          local: inTurn(opened),
          remote: serverOf(run),
          run,
          base,
          now,
          reports,
          unsentConflictCopies,
          sent: sentUnkept,
          folderName: folder.name,
          onProgress: (done: number, total: number) => {
            if (first) {
              progress = options.uploading === true ? { done, total, up: true } : { done, total };
            } else {
              transfer = { done, total };
            }
            notify();
          },
        });
        run.step("saveState");
        const next: LocalSyncState = {
          cursor: report.cursor,
          base: report.base,
          skipped: report.skipped,
          reports: report.reports,
          unsentConflictCopies: report.unsentConflictCopies,
          modifiedAt: report.modifiedAt,
        };
        let after: FolderSnapshot | undefined;
        yield* await keep(kept, next, async () => {
          // The hashes are those of the listing, which hashes what this sync wrote.
          after = await snapshotOf(opened);
          return readHashCache(folder);
        });
        settleSent(sentUnkept, report);
        known = new Map(report.known);
        // One that changed under the sync was not sent, and waits for the next.
        const missed = new Set(
          report.skipped.flatMap(({ path, reason }) =>
            reason === "changedDuringSync" ? path : [],
          ),
        );
        noLongerDirty(new Map([...sent].filter(([path]) => !missed.has(nfc(path)))));
        for (const path of sent.keys()) movedFrom.delete(path);
        // What another program changed while this sync ran is left for the next look to find.
        looks.leftAs(
          after === undefined ? before : leftBySync(before ?? new Map(), after, base, next.base),
        );
        return { report, sent };
      }),
    );

  /**
   * Syncs only the files changed in Kushi (單檔同步), listing neither side:
   * "alone" when that did it. When a full sync is owed, there are many, whose
   * progress only that tells (`LARGE_BATCH`), or this is not
   * certain to be right, everything syncs in full, what this got done until
   * then kept. Runs under the lock.
   */
  const syncChangedOnce = (run: SyncRun): AsyncResult<Synced | "alone", MirrorError> =>
    run.until(
      gen(async function* () {
        if (fullOwed || local === undefined || dirty.size >= LARGE_BATCH) {
          if (dirty.size >= LARGE_BATCH) fullSyncReason ??= "manyChanges";
          return yield* await syncOnce(run);
        }
        const askedBy = [...asking];
        run.begin({ scope: "files", triggers: askedBy });
        asking.clear();
        run.step("readState");
        clearChangedTimer();
        const opened = yield* await local;
        // Read again each time: another tab, or `kushi sync`, may have synced meanwhile.
        const kept = yield* await readSyncState(folder);
        await catchUp(kept);
        const sending: ReadonlyMap<NotePath, number> = new Map(dirty);
        const synced = await syncFiles({
          local: opened,
          remote: serverOf(run),
          run,
          state: kept,
          known,
          paths: [...sending.keys()],
          deleted: trashed,
          sent: sentUnkept,
        });
        const { state: next, settled: paths, rest } = synced;
        run.step("saveState");
        yield* await keep(kept, next, () => {
          // A file deleted is hashed where it went too, as a listing would.
          const inTrash = paths.flatMap((path) => trashed.get(path) ?? []);
          return opened.rehash([...paths, ...inTrash]);
        });
        forgetSent(sentUnkept, paths);
        for (const file of synced.sent) known.set(nfc(file.path), file);
        for (const path of synced.deleted) known.delete(path);
        if (paths.length > 0) {
          looks.leftSynced(next.base, paths);
          const alike = new Set<string>(paths);
          const sent = new Map([...sending].filter(([path]) => alike.has(nfc(path))));
          noLongerDirty(sent);
          for (const path of sent.keys()) if (!dirty.has(path)) movedFrom.delete(path);
        }
        if (rest._tag === "Ok") {
          // Watched only since this sync began, the server is not followed yet.
          if (next.cursor !== undefined) follow(next.cursor);
          return "alone" as const;
        }
        if (rest.error._tag === "NeedsFullSync") {
          run.end(rest);
          for (const trigger of askedBy) asking.add(trigger);
          fullSyncReason = rest.error.reason;
          return yield* await syncOnce(log.start());
        }
        return yield* fail(rest.error);
      }),
    );

  /** Notes that the folder is in line with the server as of now (上次同步). */
  const syncedNow = () => {
    lastSynced = now();
    options.synced?.(lastSynced);
  };

  /** Settles once the change a sync is making to a file in the folder now is made. */
  let receiving: Promise<void> | undefined;
  /** The changes Kushi is making to files in the folder now. */
  const writing = new Set<Promise<unknown>>();
  /**
   * Makes a change to a file in the folder. Not while a sync is changing
   * one there: each looks at what is there before it writes, and
   * neither would see the other.
   */
  const changeHere = async <T>(change: () => Promise<T>): Promise<T> => {
    if (receiving !== undefined) {
      await receiving;
      return changeHere(change);
    }
    const changing = change();
    writing.add(changing);
    return changing.finally(() => writing.delete(changing));
  };
  /** The other way round: `write` what a sync brings once Kushi's own changes are made, and before the next. */
  const receiveHere = async <T>(write: () => Promise<T>): Promise<T> => {
    const { promise, resolve } = Promise.withResolvers<void>();
    receiving = promise;
    await Promise.allSettled(writing);
    return write().finally(() => {
      receiving = undefined;
      resolve();
    });
  };
  /** `opened` for a sync, which changes no file there while Kushi is changing one. */
  const inTurn = (opened: LocalFolder): LocalFolder => ({
    ...opened,
    write: (...args) => receiveHere(() => opened.write(...args)),
    deleteFile: (...args) => receiveHere(() => opened.deleteFile(...args)),
    rename: (...args) => receiveHere(() => opened.rename(...args)),
  });

  /**
   * Takes `changes`, which the server pushed, into the folder, each file by
   * itself (單檔同步): those synced already, here or in another tab, are
   * passed over. False when everything is to be synced in full instead, as
   * for many at once (`LARGE_BATCH`). Told of by `run`, which it ends, or
   * drops when it took in nothing: the full sync is told of by itself. Runs
   * under the lock.
   */
  const takeIn = async (changes: Changes, run: SyncRun): Promise<boolean> => {
    run.begin({ scope: "received", triggers: ["push"] });
    run.step("readState");
    await recalled;
    const kept = await readSyncState(folder);
    if (kept._tag === "Err") {
      run.drop(kept);
      return false;
    }
    if (kept.value.cursor === undefined) {
      run.drop(err({ _tag: "NeedsFullSync", reason: "neverSynced" } as const));
      return false;
    }
    await catchUp(kept.value);
    if (filesBehind(kept.value.base, changes.changes) >= LARGE_BATCH) {
      fullSyncReason = "manyChanges";
      run.drop(err({ _tag: "NeedsFullSync", reason: "manyChanges" } as const));
      return false;
    }
    const opened = await local;
    if (opened?._tag !== "Ok") {
      run.drop(opened);
      return false;
    }
    const { value: whole } = opened;
    const {
      state: next,
      received: paths,
      rest,
    } = await receiveChanges({
      local: inTurn(whole),
      remote: serverOf(run),
      run,
      state: kept.value,
      known,
      changes,
      sent: sentUnkept,
    });
    if (rest._tag === "Err" && rest.error._tag === "NeedsFullSync") {
      fullSyncReason = rest.error.reason;
    }
    if (paths.length === 0) {
      run.end(rest);
      // Passed over, they show the folder in line with the server, unless a full sync is owed.
      if (rest._tag === "Ok" && !fullOwed) {
        syncedNow();
        notify();
      }
      return rest._tag === "Ok";
    }
    run.step("saveState");
    const written = await keep(kept.value, next, () => whole.rehash(paths));
    run.end(written._tag === "Err" ? written : rest);
    if (written._tag === "Ok") {
      looks.leftSynced(next.base, paths);
      syncedNow();
      notify();
    }
    // In the folder all the same when the state could not be kept: a full sync finds them alike.
    tell(paths);
    // One owed is not put off by what was taken in meanwhile.
    return written._tag === "Ok" && rest._tag === "Ok" && !fullOwed;
  };

  /** What the server pushed and no turn has taken yet. */
  let pushed: Changes[] = [];

  /**
   * Takes in changes the server pushed, and syncs in full when that is not
   * certain to be right. Waits for the sync going on, here or in another
   * tab: it may be the one that made them. Those pushed while it waits are
   * taken in with them.
   */
  const received = async (changes: Changes): Promise<void> => {
    pushed.push(changes);
    if (pushed.length > 1) return;
    const run = log.start(["push"]);
    run.step("lock");
    const taken = takeTurn(async () => {
      const all = pushed;
      pushed = [];
      const { cursor } = all.at(-1) ?? changes;
      if (stopped) {
        run.drop();
        return true;
      }
      return await takeIn({ changes: all.flatMap((each) => each.changes), cursor }, run);
    });
    // `takeIn` ended or dropped it; this tells of a defect, in the lock too.
    void run.until(taken.then(() => ok(undefined))).catch(() => undefined);
    const upToDate = await taken;
    if (!upToDate) schedule(0, "push");
    // Something still waits (待送) though no sync is to come for it: this tab's
    // failed, and another may have sent it. Only a sync can tell.
    else if (dirty.size > 0 && changedTimer === undefined) void syncChanged("save");
  };

  /**
   * Follows the server from `cursor`, unless it is followed already. When it
   * no longer knows the cursor, the next sync lists from scratch, and follows
   * from there: with `syncIfExpired`, at once.
   */
  const follow = (cursor: Cursor, { syncIfExpired = false } = {}) => {
    if (following !== undefined || watchers.size === 0 || stopped) return;
    followedTo = cursor;
    let dropped = false;
    const stop = followChanges(
      server,
      cursor,
      (changes) => {
        followedTo = changes.cursor;
        void received(changes);
      },
      {
        wait: backOff,
        // The cursor expired or the server refused.
        failed: (error) => {
          // An answer come late: another subscription has taken its place.
          if (dropped) return;
          following = undefined;
          fullOwed = true;
          if (syncIfExpired && error._tag === "CursorExpired") void syncChanged("cursorExpired");
        },
      },
    );
    following = () => {
      dropped = true;
      stop();
    };
  };

  const unfollow = () => {
    following?.();
    following = undefined;
  };

  /**
   * Drops the subscription and makes it again from where it was, the person
   * having come back to Kushi: a connection half open says nothing, neither
   * what changes nor that it is lost. The server then gives what was missed.
   * One being made, or waiting to be, is tried at once instead. Not followed,
   * a refusal having ended it, a full sync is owed, which follows again.
   */
  const followAnew = () => {
    if (stopped || watchers.size === 0) return;
    if (following === undefined || followedTo === undefined) {
      // The first sync going on owes nothing, and follows once it is over.
      if (fullOwed) void syncChanged("return");
      return;
    }
    unfollow();
    follow(followedTo, { syncIfExpired: true });
  };
  let comingBackTimer: ReturnType<typeof setTimeout> | undefined;
  const cameBack = () => {
    clearTimeout(comingBackTimer);
    comingBackTimer = setTimeout(followAnew, COMING_BACK);
  };

  /** The server cannot be reached: tried again later. */
  const lostServer = () => {
    online = false;
    fullOwed = true;
    schedule(retryEvery, "retry");
  };

  /** Has the files the server failed on tried again, longer from now each time; none when `failed` is false. */
  const retryLater = (failed: boolean) => {
    retryDelay = nextRetryDelay(retryDelay, failed);
    retryAt = retryDelay === undefined ? undefined : new Date(Date.now() + retryDelay);
    if (retryDelay !== undefined) schedule(retryDelay, "retry");
  };

  /** Takes in how a sync went: the connection, what it brought, and what waits. */
  const syncEnded = (synced: Result<Synced | "alone", MirrorError>) => {
    syncing = false;
    transfer = undefined;
    if (synced._tag === "Ok") {
      online = true;
      syncedNow();
    }
    if (synced._tag === "Ok" && synced.value !== "alone") {
      downloading = false;
      progress = undefined;
      fromServer.clear();
      const { report, sent } = synced.value;
      // A file the sync leaves out is changed in the folder all the
      // same, by another program: the first sync to leave it out says so.
      const before = new Set(unsynced.map((file) => file.path));
      const newlyUnsynced = report.unsynced
        .map((file) => file.path)
        .filter((path) => !before.has(path) && !sent.has(path));
      tell([...changedHere(report), ...changedOutside(report, sent), ...newlyUnsynced]);
      // Synced up to there, a move too, which pushed again would sync in full.
      followedTo = report.cursor;
      follow(report.cursor);
      unsynced = report.unsynced;
      const failed = unsynced.some((file) => file.reason._tag === "ServerFailed");
      retryLater(failed);
    } else if (synced._tag === "Err") {
      fullOwed = true;
      const { _tag: reason } = synced.error;
      if (reason === "ServerUnreachable" || reason === "ServerFailed") lostServer();
      else if (retryAt !== undefined) {
        // It took the retry's timer: still to come, or, this having been the retry, one more.
        const left = retryAt.getTime() - Date.now();
        if (left > 0) schedule(left, "retry");
        else retryLater(true);
      }
    }
    notify();
  };

  /** Syncs in full now, or after the sync running now when one is. */
  const sync = (trigger: SyncTrigger): Promise<void> => {
    fullOwed = true;
    return syncChanged(trigger);
  };

  const somethingToSync = () => fullOwed || dirty.size > 0;

  /** Syncs what Kushi changed, in full when that is owed or needed; now, or after the sync running now. */
  const syncChanged = (trigger?: SyncTrigger): Promise<void> => {
    if (stopped || !somethingToSync()) return Promise.resolve();
    if (trigger !== undefined) asking.add(trigger);
    if (running !== undefined) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        syncing = true;
        notify();
        const run = log.start(asking);
        run.step("lock");
        syncEnded(await run.until(takeTurn(() => syncChangedOnce(run))));
      } while (again && somethingToSync());
      running = undefined;
      looks.lookIfOwed();
    })();
    return running;
  };

  /** Syncs in full `delay` ms from now. */
  const schedule = (delay: number, trigger: SyncTrigger) => {
    clearTimeout(timer);
    if (stopped) return;
    // One in the meantime answers it too; a retry is not asked for until it is due.
    if (trigger !== "retry") asking.add(trigger);
    timer = setTimeout(() => void sync(trigger), delay);
  };

  /** Syncs what Kushi changed `syncDelay` ms from now, counting from its last change. */
  const scheduleChanged = () => {
    clearChangedTimer();
    if (stopped) return;
    asking.add("save");
    changedTimer = setTimeout(() => {
      changedTimer = undefined;
      void syncChanged("save");
    }, syncDelay);
  };

  events?.addEventListener("online", () => void sync("online"));
  // The page may not come back. Before it reaches the document, where what is recorded is sent.
  events?.addEventListener("visibilitychange", log.flush, { capture: true });

  /** Finds what another program changes in the folder, and hears the person come back. */
  const looks: FolderLooks = folderLooks({
    sharedName,
    lookEvery,
    events,
    exclusively,
    folder: async () => {
      const opened = await local;
      return opened?._tag === "Ok" ? opened.value : undefined;
    },
    mayLook: () => !stopped && running === undefined,
    aboutToSend: () => new Set(changedTimer === undefined ? [] : [...dirty.keys()].map(nfc)),
    changed: (by) => void sync(by),
    looked: log.looked,
    cameBack,
  });

  /** Notes `path` as changed in Kushi, and syncs soon. */
  const changed = <T, E>(path: NotePath, result: Result<T, E>): Result<T, E> => {
    if (result._tag === "Ok") {
      lastChange += 1;
      dirty.set(path, lastChange);
      trashed.delete(nfc(path));
      notify();
      scheduleChanged();
    }
    return result;
  };

  // Reading what is not in the folder yet -------------------------------------

  const fromServerRead = async (path: NotePath) => {
    const read = mapError(await server.read(path), readFailed);
    if (read._tag === "Ok") fromServer.set(path, read.value.version);
    return read;
  };

  /**
   * The files in the folder with their modification times (修改時間): the
   * server's for a file as the last sync left it, as the folder has only the
   * time the sync wrote it; the folder's own for one changed here since. The
   * hash cache tells the two apart without reading any file. `serverTimes`
   * gives the times of files the first sync has not finished with.
   */
  const withServerTimes = async (
    entries: readonly VaultEntry[],
    serverTimes: ReadonlyMap<string, number> = new Map(),
  ): Promise<readonly VaultEntry[]> => {
    await recalled;
    const { base, modifiedAt, hashes } = lastSync;
    const timeOf = (file: VaultFile): number | undefined => {
      const path = file.path.normalize("NFC");
      const before = movedFrom.get(file.path)?.normalize("NFC") ?? path;
      const syncedHash = base.files[before];
      if (syncedHash === undefined) {
        return dirty.has(file.path) ? undefined : serverTimes.get(path);
      }
      const hashed = hashes.get(path) ?? hashes.get(before);
      return hashed?.modified === file.modifiedAt && hashed?.hash === syncedHash
        ? modifiedAt[before]
        : undefined;
    };
    const timed = (entry: VaultEntry): VaultEntry => {
      if (entry.kind === "folder") return { ...entry, children: entry.children.map(timed) };
      const time = timeOf(entry);
      return time === undefined ? entry : { ...entry, modifiedAt: time };
    };
    return entries.map(timed);
  };

  const listTree = async (): AsyncResult<readonly VaultEntry[], VaultAccessFailed> => {
    const here = await files.listTree();
    if (here._tag === "Err") return here;
    if (!downloading) return ok(await withServerTimes(here.value));
    const listing = await server.list();
    if (listing._tag === "Err") return ok(await withServerTimes(here.value));
    const serverTimes = new Map(
      listing.value.entries.flatMap((entry): [string, number][] =>
        entry.kind === "file" && entry.modifiedAt !== undefined
          ? [[entry.path.normalize("NFC"), entry.modifiedAt]]
          : [],
      ),
    );
    const inFolder = flatten(await withServerTimes(here.value, serverTimes));
    const paths = new Set(inFolder.map((entry) => entry.path));
    return ok(
      treeOf([...inFolder, ...listing.value.entries.filter((entry) => !paths.has(entry.path))]),
    );
  };

  /** `read` in the folder, else, while downloading, `fallback` from the server. */
  const orServer = async <T, E extends { readonly _tag: string }>(
    read: () => AsyncResult<T, E>,
    fallback: () => AsyncResult<T, E | FileNotFound | VaultAccessFailed>,
  ): AsyncResult<T, E | FileNotFound | VaultAccessFailed> => {
    const here = await read();
    if (here._tag === "Ok" || here.error._tag !== "FileNotFound" || !downloading) return here;
    return fallback();
  };

  // Deleting before the first sync is done ------------------------------------

  /**
   * Whether no sync has finished yet: none knows what both sides hold, so a
   * file missing from the folder is one to download, not one deleted here.
   */
  const beforeFirstSync = async (): Promise<boolean> => {
    await recalled;
    return downloading && nothingSynced(lastSync);
  };

  /**
   * Moves the file at `from` to `to`, in `.trash/`, before the first sync is
   * done. Left to the sync it would come down again, so it is deleted on the
   * server at once, into its trash too: before it leaves the folder, or, not
   * down yet, once its content is in `.trash/`. With the server out of
   * reach it stays where it is.
   */
  const trashBeforeFirstSync: Vault["moveFile"] = (from, to, expected) =>
    gen(async function* () {
      const onServer = await fromServerRead(from);
      if (onServer._tag === "Err") {
        if (onServer.error._tag !== "FileNotFound") return yield* fail(onServer.error);
        return yield* await files.moveFile(from, to, expected);
      }
      const { content, version } = onServer.value;
      const deleteThere = async () => {
        const deleted = mapError(await server.deleteFile(from, version), (error) =>
          deleteFailed(from, error),
        );
        return deleted._tag === "Err" && deleted.error._tag === "FileNotFound"
          ? ok(undefined)
          : deleted;
      };
      const here = await files.readVersion(from);
      if (here._tag === "Ok") {
        yield* unchangedSince(from, here.value, expected);
        yield* await deleteThere();
        return yield* await files.moveFile(from, to, here.value);
      }
      if (here.error._tag !== "FileNotFound") return yield* fail(here.error);
      yield* unchangedSince(from, { token: version }, expected);
      yield* mapError(await files.createFile(to, content), (error) =>
        // The server took it, so no limit of the folder's stops it.
        error._tag === "FileTooLarge" ? new VaultAccessFailed(error) : error,
      );
      return yield* await deleteThere();
    });

  /**
   * Removes the empty folder at `path` before the first sync is done, on the
   * server too, which would have it made here again; it may be only there.
   */
  const removeFolderBeforeFirstSync: Vault["removeEmptyFolder"] = async (path) => {
    const here = await files.removeEmptyFolder(path);
    if (here._tag === "Err" && here.error._tag !== "FileNotFound") return here;
    const there = mapError(await server.deleteFolder(path), (error) =>
      error._tag === "FolderNotEmpty" ? error : readFailed(error),
    );
    // Only in the folder, or only on the server: gone from where it was.
    return there._tag === "Err" && there.error._tag === "FileNotFound" ? here : there;
  };

  // Renaming and moving -------------------------------------------------------

  const renamedNotes = createRenamedNotes();
  /** The rename going on now: notes are written once it is over, on what it made of them. */
  let renaming:
    | { readonly from: NotePath; readonly to: NotePath; readonly moved: Promise<boolean> }
    | undefined;

  /**
   * Writes a note in the folder. One based on the note as it was before a
   * rename moved it or rewrote its links gets the same rewrites, and is no
   * conflict; with nothing but them, the file has it already.
   */
  const writeHere: Vault["writeNote"] = async (path, text, expected) => {
    const since = renamedNotes.since(path, expected);
    const file = since === undefined ? undefined : await files.readNote(path);
    if (
      since === undefined ||
      file?._tag !== "Ok" ||
      sha256Hex(encodeUtf8(file.value.text)) !== since.hash
    ) {
      return changed(path, await files.writeNote(path, text, expected));
    }
    const { version } = file.value;
    const redone = redoRelinks(since.relinks, text);
    return redone === file.value.text
      ? ok({ token: version.token, ...withModifiedAt(lastSync.modifiedAt[nfc(path)]) })
      : changed(path, await files.writeNote(path, redone, version));
  };

  /** The files at or inside `from`, or notes whose links `plan` changes, with changes not on the server. */
  const unsentFor = async (
    opened: LocalFolder,
    plan: MovePlan,
    from: NotePath,
    report: MirrorReport,
  ): Promise<NotePath | undefined> => {
    const names = namesAMoveChanges(plan);
    const unsent = new Set<string>([
      ...report.unsynced.map((file) => file.path),
      ...report.skipped.flatMap((file) => (file.reason === "changedDuringSync" ? [file.path] : [])),
      ...dirty.keys(),
    ]);
    for (const raw of unsent) {
      const path = parseNotePath(raw);
      if (path._tag === "Err") continue;
      const here = nfc(path.value);
      if (isWithin(here, from)) return here;
      if (!isNote(here)) continue;
      const read = await opened.read(here);
      const text = read._tag === "Ok" ? decodeUtf8(read.value) : read;
      if (text._tag === "Ok" && [...linkNamesIn(text.value)].some((name) => names.has(name))) {
        return here;
      }
    }
    return undefined;
  };

  /**
   * Has the folder follow a move the server made: what is at `from` moves
   * (`hash` given for a file), the links it rewrote are rewritten here, and
   * the sync state with them. What cannot is left to the next sync, which
   * finds what the server did as any change made there.
   */
  const followMove = async (
    opened: LocalFolder,
    move: FolderMove,
    hash: ContentHash | undefined,
    plan: MovePlan,
    rewritten: readonly RewrittenNote[],
  ): Promise<void> => {
    const kept = await readSyncState(folder);
    const moved = await moveInFolder(opened, move, hash);
    if (kept._tag === "Err" || moved._tag === "Err") return;
    const next = stateAfterMove(kept.value, move);
    const rewrote = await rewriteInFolder(opened, plan, rewritten, next.base.files);
    const after = {
      ...next,
      base: { ...next.base, files: { ...next.base.files, ...rewrote } },
    };
    renamedNotes.remember(plan, rewritten, rewrote, lastSync.hashes);
    // Not kept, the next sync goes by the state from before, and keeps both where it cannot tell.
    if ((await writeSyncState(folder, after))._tag === "Err") return;
    lastSync = { ...after, hashes: hashesAfterMove(lastSync.hashes, move) };
  };

  /** Renames under the sync's lock: sends what is unsent, has the server rename, and the folder follow. */
  const renameAlone = (
    from: NotePath,
    to: NotePath,
    run: SyncRun,
  ): AsyncResult<Relinked, ServerMoveError> =>
    gen(async function* () {
      // Those begun before the rename, so the sync sends them.
      await Promise.allSettled(writing);
      asking.add("move");
      const sent = await syncOnce(run);
      syncEnded(sent);
      const cannotUse = (error: MirrorError) => new VaultAccessFailed(error);
      const { report } = yield* mapError(sent, cannotUse);
      const opened = yield* mapError(
        await (local ??= openFileSystemLocalFolder(folder)),
        cannotUse,
      );
      const here = yield* mapError(await opened.list(), cannotUse);
      const there = yield* mapError(await server.list(), accessFailed);
      const move = { from: nfc(from), to: nfc(to) };
      const source = here.find((entry) => entry.path === move.from);
      if (!there.entries.some((entry) => nfc(entry.path) === move.from)) {
        // Excluded (排除路徑), when the folder has it.
        return yield* fail(
          source === undefined
            ? new FileNotFound(from)
            : new VaultAccessFailed(new NotOnServer(from)),
        );
      }
      // Something only the folder has, excluded: the server would not see it is in the way.
      const sameName = (one: string, other: string) =>
        opened.caseSensitive ? one === other : one.toLowerCase() === other.toLowerCase();
      if (here.some((entry) => entry !== source && sameName(entry.path, move.to))) {
        return yield* fail(new AlreadyExists(to));
      }
      const spell = spelledAs(there.entries);
      const paths = there.entries.flatMap((entry) => (entry.kind === "file" ? [entry.path] : []));
      const plan = planServerMove(paths, spell(from), spell(to));
      const unsent = await unsentFor(opened, plan, move.from, report);
      if (unsent !== undefined) {
        return yield* fail(new VaultAccessFailed(new NotOnServer(unsent)));
      }
      yield* mapError(
        await canHoldName(folder, nameOf(to)),
        (error) => new VaultAccessFailed(error),
      );
      const moved = await server.move(spell(from), spell(to), { links: "rewrite" });
      if (moved._tag === "Err") {
        if (moved.error._tag === "ServerUnreachable") lostServer();
        return yield* fail(moveFailed(from, moved.error));
      }
      const { rewritten } = moved.value;
      if (source !== undefined) {
        const hash = source.kind === "file" ? source.hash : undefined;
        await followMove(opened, move, hash, plan, rewritten);
      }
      // Renamed already, whether this sync gets through or not.
      asking.add("move");
      syncEnded(await syncOnce(log.start()));
      return { rewritten: rewritten.map((note) => note.path) };
    });

  /**
   * Renames or moves on the server, and the folder with it (ADR 0011). Takes
   * the sync's turn: one asked for meanwhile runs after. `beforeMove` is
   * called once the sync going on, maybe a long one, is over: what it writes
   * is sent first.
   */
  const renameWithLinks = async (
    from: NotePath,
    to: NotePath,
    beforeMove?: () => Promise<void>,
  ): AsyncResult<Relinked, ServerMoveError> => {
    // Before waiting for the sync going on: the first may go on for long.
    if (!online || downloading || stopped) return err(new VaultAccessFailed(new Offline()));
    if (running !== undefined) {
      await running;
      return renameWithLinks(from, to, beforeMove);
    }
    if (beforeMove !== undefined) {
      await beforeMove();
      return renameWithLinks(from, to);
    }
    const { promise: moved, resolve } = Promise.withResolvers<boolean>();
    renaming = { from, to, moved };
    clearTimeout(timer);
    clearChangedTimer();
    const going = (async () => {
      syncing = true;
      notify();
      const run = log.start(["move"]);
      run.step("lock");
      const renamed = await run.until(takeTurn(() => renameAlone(from, to, run)));
      syncing = false;
      renaming = undefined;
      running = undefined;
      if (again) {
        again = false;
        void syncChanged();
      }
      looks.lookIfOwed();
      notify();
      resolve(renamed._tag === "Ok");
      return renamed;
    })();
    running = going.then(() => undefined);
    return going;
  };

  /** Where `path` is once the rename going on now, if it moves it, is over. */
  const onceMoved = async (path: NotePath): Promise<NotePath> => {
    if (renaming === undefined || !isWithin(path, renaming.from)) return path;
    const { from, to, moved } = renaming;
    return (await moved) ? movedAlong(path, from, to) : path;
  };

  /** The notes read from the server, as the folder does not have them yet. */
  const readFromServer = new WeakSet<NoteFile>();

  const vault: Vault = {
    ...files,
    name: options.name,
    listTree,
    readNote: async (asked) => {
      const path = await onceMoved(asked);
      return orServer(
        () => files.readNote(path),
        async () => {
          const read = await fromServerRead(path);
          if (read._tag === "Err") return read;
          const text = decodeUtf8(read.value.content);
          if (text._tag === "Err") return err(new NotUtf8(path));
          const file = { text: text.value, version: { token: read.value.version } };
          readFromServer.add(file);
          return ok(file);
        },
      );
    },
    readBytes: (path) =>
      orServer(
        () => files.readBytes(path),
        async () => {
          const read = await fromServerRead(path);
          return read._tag === "Err" ? read : ok(read.value.content);
        },
      ),
    readVersion: (path) =>
      orServer(
        () => files.readVersion(path),
        async () => {
          const read = await fromServerRead(path);
          return read._tag === "Err" ? read : ok({ token: read.value.version });
        },
      ),
    writeNote: async (path, text, expected) => {
      const version = fromServer.get(path);
      if (version === undefined || version !== expected.token) {
        if (renaming !== undefined) {
          await renaming.moved;
          return vault.writeNote(path, text, expected);
        }
        return changeHere(() => writeHere(path, text, expected));
      }
      // A note read from the server before it came down: written there.
      const written = mapError(await server.write(path, encodeUtf8(text), version), (error) =>
        writeFailed(path, error),
      );
      if (written._tag === "Err") return written;
      fromServer.set(path, written.value.version);
      schedule(syncDelay, "save");
      return ok<WrittenVersion>({
        token: written.value.version,
        ...withModifiedAt(written.value.modifiedAt),
      });
    },
    createNote: async (path, text, createOptions) => {
      const of = createOptions?.conflictOf;
      // Kept before the note is there, so no sync sends it unmarked.
      if (of !== undefined) {
        await updateState((kept) => ({
          ...kept,
          unsentConflictCopies: { ...kept.unsentConflictCopies, [path]: of },
        }));
      }
      return changeHere(async () => changed(path, await files.createNote(path, text)));
    },
    createFile: (path, bytes) =>
      changeHere(async () => changed(path, await files.createFile(path, bytes))),
    moveFile: async (from, to, expected) => {
      const toTrash = isInDotEntry(to) && (await beforeFirstSync());
      return changeHere(async () => {
        const moved = await (toTrash ? trashBeforeFirstSync : files.moveFile)(from, to, expected);
        if (moved._tag === "Err") return moved;
        const before = movedFrom.get(from) ?? from;
        movedFrom.delete(from);
        changed(from, moved);
        if (isInTrash(to)) {
          // Deleted: what is in `.trash/` is no change to send.
          trashed.set(nfc(from), to);
          return moved;
        }
        movedFrom.set(to, before);
        return changed(to, moved);
      });
    },
    createFolder: async (path) => changed(path, await files.createFolder(path)),
    removeEmptyFolder: async (path) => {
      const early = await beforeFirstSync();
      return changed(
        path,
        await (early ? removeFolderBeforeFirstSync : files.removeEmptyFolder)(path),
      );
    },
  };

  /** Stops syncing, then `stop`s for good; syncs again where that failed. */
  const stopSyncWith =
    (stop: NonNullable<RemoteStatus["stopSync"]>): NonNullable<RemoteStatus["stopSync"]> =>
    async (access) => {
      stopped = true;
      again = false;
      clearTimeout(timer);
      clearChangedTimer();
      unfollow();
      await running;
      // Under the lock, so a look or a report going on ends before
      // `.kushi/local/` is deleted, and cannot write it back after.
      const done = await takeTurn(async () => {
        const result = await stop(access);
        if (result._tag === "Ok") detached = EMPTY_LOCAL_SYNC_STATE;
        return result;
      });
      if (done._tag === "Err") {
        stopped = false;
        schedule(0, "stopFailed");
      } else {
        // Another tab looks from then on.
        looks.stop();
      }
      return done;
    };

  const remoteVault: RemoteVault = {
    ...vault,
    remote: {
      online: () => online,
      pending: () => dirty.size,
      syncing: () => syncing,
      lastSynced: () => lastSynced,
      server: options.origin,
      vaultId: options.vaultId,
      localFolder: folder.name,
      firstSyncDone: () => !downloading,
      readInFolder: files.readBytes,
      noteFrom: (file) => (readFromServer.has(file) ? "server" : "folder"),
      download: () => progress,
      transfer: () => transfer,
      unsynced: () => unsynced,
      retryAt: () => retryAt,
      retryNow: () => void sync("manual"),
      activity: (query) => server.activity(query),
      report: (event) => void reportsKept.report(event),
      offlineAccess: () => "folder",
      setOfflineAccess: (access) => {
        options.offlineAccess.write(access);
        notify();
      },
      ...(options.stopSync === undefined ? {} : { stopSync: stopSyncWith(options.stopSync) }),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };

  // Catching up on what changed while Kushi was closed.
  void sync("open");

  return {
    vault: remoteVault,
    capabilities: {
      renameWithLinks,
      watch: (onChange) => {
        watchers.add(onChange);
        if (detached === undefined) looks.start();
        void state?.then((loaded) => {
          if (loaded._tag === "Ok" && loaded.value.cursor !== undefined && !syncing) {
            follow(loaded.value.cursor);
          }
        });
        return () => {
          watchers.delete(onChange);
          if (watchers.size > 0) return;
          unfollow();
          looks.stop();
        };
      },
    },
  };
};
