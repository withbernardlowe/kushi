// The Local Copy (本機副本): a vault on a Kushi server kept as real files in
// a folder on this computer, which Obsidian and git can open too. Kushi
// reads and writes the folder as in local mode, and runs the CLI's sync
// engine (`syncMirror`) between the folder and the server while it is open:
// as it opens, to catch up on what changed while it was closed; after each
// change made in Kushi; as the server pushes what other devices change; and
// when another program (Obsidian, say) changes the folder, found by looking
// at it now and then and on coming back to Kushi.
// The binding and the sync state live in the folder's `.kushi/local/`, in the
// CLI's format, so `kushi sync --watch` can take over (ADR 0013).
//
// Until the first download is done, a note not yet in the folder is read
// from the server, and written there too; the sync brings it down after.
import {
  ChangedOutside,
  FileNotFound,
  isInDotEntry,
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
import { decodeUtf8, encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import {
  followChanges,
  type ListEntry,
  type LocalEntry,
  type LocalFolder,
  type LocalFolderFailed,
  type MirrorError,
  type MirrorReport,
  nextRetryDelay,
  type RequestError,
  type ServerVault,
  type ServerVersion,
  syncMirror,
  type TooLarge,
  type Unsubscribe,
  type UnsyncedFile,
  type VaultAdapter,
  type VersionConflict,
  withModifiedAt,
} from "@kushi/core/sync/index.ts";
import { EMPTY_LOCAL_SYNC_STATE, type LocalSyncState } from "@kushi/core/sync/local-state.ts";
import type { HashCache } from "@kushi/core/sync/hash-cache.ts";
import { openFileSystemLocalFolder } from "./file-system-local-folder.ts";
import { fileSystemVault, unchangedSince } from "./file-system-vault.ts";
import { type DeviceSetting, treeOf } from "./kushi-server-vault.ts";
import { reportQueue } from "./report-queue.ts";
import { readHashCache, readSyncState, writeSyncState } from "./local-copy-folder.ts";
import type { OfflineAccess, Progress, RemoteStatus, RemoteVault } from "./remote-vault.ts";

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
   * How often the folder is looked at for changes made outside Kushi, by
   * Obsidian say (ms); 10 s by default, as `kushi sync --watch`.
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
};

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

/** Every path in `entries`, nested, as a flat list. */
const flatten = (entries: readonly VaultEntry[]): ListEntry[] =>
  entries.flatMap((entry): ListEntry[] =>
    entry.kind === "folder"
      ? [{ kind: "folder", path: entry.path }, ...flatten(entry.children)]
      : [
          {
            kind: "file",
            path: entry.path,
            version: "",
            hash: "",
            ...withModifiedAt(entry.modifiedAt),
          },
        ],
  );

/**
 * The folder as a listing sees it, to tell whether anything changed since
 * the last look; undefined when it cannot be listed.
 */
const fingerprintOf = async (local: LocalFolder): Promise<string | undefined> => {
  const listed = await local.list();
  if (listed._tag === "Err") return undefined;
  return listed.value
    .map((entry: LocalEntry) =>
      entry.kind === "file" ? `${entry.path}\0${entry.hash}` : entry.path,
    )
    .toSorted()
    .join("\n");
};

/** The paths a sync sent from the folder that Kushi did not change itself: changed outside. */
const changedOutside = (report: MirrorReport, sent: ReadonlySet<string>): string[] =>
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
 * are those of local mode plus `watch`: what a sync brings into the folder
 * is told as a change made elsewhere.
 */
export const localCopyAdapter = (
  options: LocalCopyOptions,
): VaultAdapter & { readonly vault: RemoteVault } => {
  const { folder, server } = options;
  const files = fileSystemVault(folder);
  const now = options.now ?? (() => new Date());
  const syncDelay = options.syncDelay ?? 500;
  const retryEvery = options.retryEvery ?? 15_000;
  const lookEvery = options.lookEvery ?? 10_000;
  const events = options.events ?? (typeof window === "undefined" ? undefined : window);
  const exclusively =
    options.exclusively ??
    (<T>(run: () => Promise<T>): Promise<T> =>
      navigator.locks.request(`kushi-local-copy ${options.origin} ${options.vaultId}`, run));
  /**
   * The sync state once `.kushi/local/` is deleted (停止同步), kept in memory
   * so that nothing makes it again; undefined while the folder has it. Set
   * and read under the lock.
   */
  let detached: LocalSyncState | undefined;
  /** Changes the folder's sync state with `change`, alone; undefined when it cannot be read or written. */
  const updateState = (change: (state: LocalSyncState) => LocalSyncState) =>
    exclusively(async () => {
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
  /** Paths changed in Kushi and not yet synced (待送). */
  const dirty = new Set<NotePath>();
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

  let local: Promise<Result<LocalFolder, LocalFolderFailed>> | undefined;
  let state: Promise<Result<LocalSyncState, LocalFolderFailed>> | undefined;
  /** The sync running now; another asked for meanwhile runs after it. */
  let running: Promise<void> | undefined;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let following: Unsubscribe | undefined;
  /** Whether syncing is stopped (停止同步): nothing syncs, nor looks at the folder, from then on. */
  let stopped = false;
  /** The folder as the last sync left it; a look that sees it otherwise syncs. */
  let lastLocal: string | undefined;
  /** The folder as the last look saw it, changed and maybe still changing. */
  let settling: string | undefined;
  /** The look going on now; a sync waits for it, as both list the folder. */
  let looking: Promise<void> | undefined;

  /** What one sync brought: the engine's report, and the paths Kushi had changed. */
  type Synced = { readonly report: MirrorReport; readonly sent: ReadonlySet<string> };

  /**
   * What the last sync knew: the files both sides held, their modification
   * times and hashes. Kept here, as reading them from the folder while a
   * sync replaces the files can find them missing.
   */
  let lastSync: Pick<LocalSyncState, "base" | "modifiedAt"> & { readonly hashes: HashCache } = {
    ...EMPTY_LOCAL_SYNC_STATE,
    hashes: new Map(),
  };
  /** Done once what the folder kept of its last sync, before Kushi opened it, is in `lastSync`. */
  const recalled = (async () => {
    const [kept, hashes] = await Promise.all([readSyncState(folder), readHashCache(folder)]);
    if (kept._tag === "Ok") lastSync = { ...kept.value, hashes };
  })();

  const syncOnce = (): AsyncResult<Synced, MirrorError> =>
    gen(async function* () {
      await recalled;
      local ??= openFileSystemLocalFolder(folder);
      // Read again each time: another tab, or `kushi sync`, may have synced meanwhile.
      state = readSyncState(folder);
      const opened = yield* await local;
      const { base, reports, unsentConflictCopies } = yield* await state;
      const first = Object.keys(base.files).length === 0 && base.folders.length === 0;
      if (!first && downloading) {
        downloading = false;
        notify();
      }
      const sent: ReadonlySet<NotePath> = new Set(dirty);
      const before = await fingerprintOf(opened);
      const report = yield* await syncMirror({
        local: opened,
        remote: server,
        base,
        now,
        reports,
        unsentConflictCopies,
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
      const next: LocalSyncState = {
        cursor: report.cursor,
        base: report.base,
        skipped: report.skipped,
        reports: report.reports,
        unsentConflictCopies: report.unsentConflictCopies,
        modifiedAt: report.modifiedAt,
      };
      state = Promise.resolve(ok(next));
      yield* await writeSyncState(folder, next);
      for (const path of sent) dirty.delete(path);
      const after = await fingerprintOf(opened);
      lastSync = { ...next, hashes: await readHashCache(folder) };
      for (const path of sent) movedFrom.delete(path);
      // The folder changed while this sync ran, and not by it (a file too
      // large deleted meanwhile, say): the next look sees it and syncs again.
      lastLocal = after !== before && changedHere(report).length === 0 ? before : after;
      settling = undefined;
      return { report, sent };
    });

  const follow = (cursor: string) => {
    if (following !== undefined || watchers.size === 0 || stopped) return;
    following = followChanges(server, cursor, () => schedule(0), {
      wait: backOff,
      // The cursor expired or the server refused: the next sync lists from scratch.
      failed: () => {
        following = undefined;
      },
    });
  };

  /** Syncs now, or after the sync running now when one is. */
  const sync = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (running !== undefined) {
      again = true;
      return running;
    }
    running = (async () => {
      await looking;
      do {
        again = false;
        syncing = true;
        notify();
        const synced = await exclusively(syncOnce);
        syncing = false;
        transfer = undefined;
        if (synced._tag === "Ok") {
          online = true;
          downloading = false;
          progress = undefined;
          fromServer.clear();
          lastSynced = now();
          options.synced?.(lastSynced);
          const { report, sent } = synced.value;
          // A file the sync leaves out is changed in the folder all the
          // same, by another program: the first sync to leave it out says so.
          const before = new Set(unsynced.map((file) => file.path));
          const newlyUnsynced = report.unsynced
            .map((file) => file.path)
            .filter((path) => !before.has(path) && !sent.has(path));
          tell([...changedHere(report), ...changedOutside(report, sent), ...newlyUnsynced]);
          follow(report.cursor);
          unsynced = report.unsynced;
          const failed = unsynced.some((file) => file.reason._tag === "ServerFailed");
          retryDelay = nextRetryDelay(retryDelay, failed);
          retryAt = retryDelay === undefined ? undefined : new Date(Date.now() + retryDelay);
          if (retryDelay !== undefined) schedule(retryDelay);
        } else if (
          synced.error._tag === "ServerUnreachable" ||
          synced.error._tag === "ServerFailed"
        ) {
          online = false;
          schedule(retryEvery);
        }
        notify();
      } while (again);
      running = undefined;
    })();
    return running;
  };

  /** Syncs `delay` ms from now, unless a sync is due sooner. */
  const schedule = (delay: number) => {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(() => void sync(), delay);
  };

  events?.addEventListener("online", () => void sync());

  /**
   * Looks at the folder for changes made outside Kushi, and syncs when it
   * finds some. With `settle`, as when polling, a change syncs only once two
   * looks in a row see the same folder: a folder another program moves one
   * file at a time is then one folder move, not one per file (as
   * `kushi sync --watch`). Coming back to Kushi syncs at once.
   */
  const look = async (settle: boolean) => {
    if (stopped || running !== undefined || looking !== undefined || lastLocal === undefined) {
      return;
    }
    let seen: string | undefined;
    // Listing saves the hash cache into the folder: it runs under the same
    // lock as a sync, so no other writer sees the folder mid-write.
    looking = exclusively(async () => {
      const opened = await local;
      if (opened?._tag === "Ok") seen = await fingerprintOf(opened.value);
    });
    await looking;
    looking = undefined;
    if (seen === undefined || seen === lastLocal) {
      settling = undefined;
      return;
    }
    if (settle && seen !== settling) {
      settling = seen;
      return;
    }
    void sync();
  };

  /** Looks at the folder every `lookEvery` ms, and on coming back to Kushi, while watched. */
  const startLooking = () => {
    const every = setInterval(() => void look(true), lookEvery);
    const comingBack = () => void look(false);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") comingBack();
    };
    events?.addEventListener("focus", comingBack);
    events?.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      clearInterval(every);
      events?.removeEventListener("focus", comingBack);
      events?.removeEventListener("visibilitychange", onVisibilityChange);
    };
  };
  let stopLooking: (() => void) | undefined;

  /** Notes `path` as changed in Kushi, and syncs soon. */
  const changed = <T, E>(path: NotePath, result: Result<T, E>): Result<T, E> => {
    if (result._tag === "Ok") {
      dirty.add(path);
      notify();
      schedule(syncDelay);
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
    const { base } = lastSync;
    return downloading && Object.keys(base.files).length === 0 && base.folders.length === 0;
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

  const vault: Vault = {
    ...files,
    name: options.name,
    listTree,
    readNote: (path) =>
      orServer(
        () => files.readNote(path),
        async () => {
          const read = await fromServerRead(path);
          if (read._tag === "Err") return read;
          const text = decodeUtf8(read.value.content);
          return text._tag === "Ok"
            ? ok({ text: text.value, version: { token: read.value.version } })
            : err(new NotUtf8(path));
        },
      ),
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
        return changed(path, await files.writeNote(path, text, expected));
      }
      // A note read from the server before it came down: written there.
      const written = mapError(await server.write(path, encodeUtf8(text), version), (error) =>
        writeFailed(path, error),
      );
      if (written._tag === "Err") return written;
      fromServer.set(path, written.value.version);
      schedule(syncDelay);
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
      return changed(path, await files.createNote(path, text));
    },
    createFile: async (path, bytes) => changed(path, await files.createFile(path, bytes)),
    moveFile: async (from, to, expected) => {
      const toTrash = isInDotEntry(to) && (await beforeFirstSync());
      const moved = await (toTrash ? trashBeforeFirstSync : files.moveFile)(from, to, expected);
      if (moved._tag === "Ok") {
        movedFrom.set(to, movedFrom.get(from) ?? from);
        movedFrom.delete(from);
      }
      return changed(to, changed(from, moved));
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
      following?.();
      following = undefined;
      await running;
      // Under the lock, so a look or a report going on ends before
      // `.kushi/local/` is deleted, and cannot write it back after.
      const done = await exclusively(async () => {
        const result = await stop(access);
        if (result._tag === "Ok") detached = EMPTY_LOCAL_SYNC_STATE;
        return result;
      });
      if (done._tag === "Err") {
        stopped = false;
        schedule(0);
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
      download: () => progress,
      transfer: () => transfer,
      unsynced: () => unsynced,
      retryAt: () => retryAt,
      retryNow: () => void sync(),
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
  void sync();

  return {
    vault: remoteVault,
    capabilities: {
      watch: (onChange) => {
        watchers.add(onChange);
        stopLooking ??= startLooking();
        void state?.then((loaded) => {
          if (loaded._tag === "Ok" && loaded.value.cursor !== undefined && !syncing) {
            follow(loaded.value.cursor);
          }
        });
        return () => {
          watchers.delete(onChange);
          if (watchers.size > 0) return;
          following?.();
          following = undefined;
          stopLooking?.();
          stopLooking = undefined;
        };
      },
    },
  };
};
