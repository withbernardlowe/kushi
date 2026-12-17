// The Local Copy (本機副本): a vault on a Kushi server kept as real files in
// a folder on this computer, which Obsidian and git can open too. Kushi
// reads and writes the folder as in local mode, and runs the CLI's sync
// engine (`syncMirror`) between the folder and the server while it is open:
// as it opens, to catch up on what changed while it was closed; after each
// change made in Kushi; and as the server pushes what other devices change.
// The binding and the sync state live in the folder's `.kushi/local/`, in the
// CLI's format, so `kushi sync --watch` can take over (ADR 0013).
//
// Until the first download is done, a note not yet in the folder is read
// from the server, and written there too; the sync brings it down after.
import {
  ChangedOutside,
  FileNotFound,
  type FileVersion,
  type NotePath,
  NotUtf8,
  parseNotePath,
  type Vault,
  VaultAccessFailed,
  type VaultEntry,
} from "@kushi/core/core/vault/index.ts";
import { type AsyncResult, err, ok, type Result } from "@kushi/core/lib/result/index.ts";
import { decodeUtf8, encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import {
  followChanges,
  type ListEntry,
  type LocalFolder,
  type LocalFolderFailed,
  type MirrorError,
  type MirrorReport,
  type ServerVault,
  type ServerVersion,
  syncMirror,
  type Unsubscribe,
  type VaultAdapter,
} from "@kushi/core/sync/index.ts";
import type { LocalSyncState } from "@kushi/core/sync/local-state.ts";
import { openFileSystemLocalFolder } from "./file-system-local-folder.ts";
import { fileSystemVault } from "./file-system-vault.ts";
import { type DeviceSetting, treeOf } from "./kushi-server-vault.ts";
import { readSyncState, writeSyncState } from "./local-copy-folder.ts";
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
  /** How long after a change made in Kushi the sync starts (ms); 500 by default. */
  readonly syncDelay?: number;
  /** How long to wait, the server unreachable, before syncing again (ms). */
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

/** Every path in `entries`, nested, as a flat list. */
const flatten = (entries: readonly VaultEntry[]): ListEntry[] =>
  entries.flatMap((entry): ListEntry[] =>
    entry.kind === "folder"
      ? [{ kind: "folder", path: entry.path }, ...flatten(entry.children)]
      : [{ kind: "file", path: entry.path, version: "", hash: "" }],
  );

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
  const events = options.events ?? (typeof window === "undefined" ? undefined : window);
  const exclusively =
    options.exclusively ??
    (<T>(run: () => Promise<T>): Promise<T> =>
      navigator.locks.request(`kushi-local-copy ${options.origin} ${options.vaultId}`, run));

  let online = true;
  let syncing = false;
  let lastSynced: Date | undefined;
  /** How far the first download has gone, while it goes on. */
  let progress: Progress | undefined;
  /** Whether the folder has not yet held every file: notes not in it are read from the server. */
  let downloading = true;
  /** Paths changed in Kushi and not yet synced (待送). */
  const dirty = new Set<string>();
  /** The versions on the server of the notes read from it, not yet in the folder. */
  const fromServer = new Map<NotePath, ServerVersion>();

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
  /** Whether syncing is stopped (停止同步): nothing syncs from then on. */
  let stopped = false;

  const syncOnce = async (): AsyncResult<MirrorReport, MirrorError> => {
    local ??= openFileSystemLocalFolder(folder);
    // Read again each time: another tab, or `kushi sync`, may have synced meanwhile.
    state = readSyncState(folder);
    const opened = await local;
    if (opened._tag === "Err") return opened;
    const from = await state;
    if (from._tag === "Err") return from;
    const base = from.value.base;
    const first = Object.keys(base.files).length === 0 && base.folders.length === 0;
    if (!first && downloading) {
      downloading = false;
      notify();
    }
    const sent = new Set(dirty);
    const synced = await syncMirror({
      local: opened.value,
      remote: server,
      base,
      now,
      ...(first
        ? {
            onProgress: (done: number, total: number) => {
              progress = { done, total };
              notify();
            },
          }
        : {}),
    });
    if (synced._tag === "Err") return synced;
    const report = synced.value;
    const next: LocalSyncState = {
      cursor: report.cursor,
      base: report.base,
      skipped: report.skipped,
    };
    state = Promise.resolve(ok(next));
    const saved = await writeSyncState(folder, next);
    if (saved._tag === "Err") return saved;
    for (const path of sent) dirty.delete(path);
    return ok(report);
  };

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
      do {
        again = false;
        syncing = true;
        notify();
        const synced = await exclusively(syncOnce);
        syncing = false;
        if (synced._tag === "Ok") {
          online = true;
          downloading = false;
          progress = undefined;
          fromServer.clear();
          lastSynced = now();
          options.synced?.(lastSynced);
          tell(changedHere(synced.value));
          follow(synced.value.cursor);
        } else if (synced.error._tag === "ServerUnreachable") {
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
    const read = await server.read(path);
    if (read._tag === "Err") {
      return err(
        read.error._tag === "FileNotFound" ? read.error : new VaultAccessFailed(read.error),
      );
    }
    fromServer.set(path, read.value.version);
    return ok(read.value);
  };

  const listTree = async (): AsyncResult<readonly VaultEntry[], VaultAccessFailed> => {
    const here = await files.listTree();
    if (here._tag === "Err" || !downloading) return here;
    const listing = await server.list();
    if (listing._tag === "Err") return here;
    const paths = new Set(flatten(here.value).map((entry) => entry.path));
    return ok(
      treeOf([
        ...flatten(here.value),
        ...listing.value.entries.filter((entry) => !paths.has(entry.path)),
      ]),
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
      const written = await server.write(path, encodeUtf8(text), version);
      if (written._tag === "Err") {
        const error = written.error;
        return err(
          error._tag === "VersionConflict"
            ? new ChangedOutside(path)
            : error._tag === "FileNotFound"
              ? error
              : new VaultAccessFailed(error),
        );
      }
      fromServer.set(path, written.value.version);
      schedule(syncDelay);
      return ok<FileVersion>({ token: written.value.version });
    },
    createNote: async (path, text) => changed(path, await files.createNote(path, text)),
    createFile: async (path, bytes) => changed(path, await files.createFile(path, bytes)),
    moveFile: async (from, to, expected) =>
      changed(to, changed(from, await files.moveFile(from, to, expected))),
    createFolder: async (path) => changed(path, await files.createFolder(path)),
    removeEmptyFolder: async (path) => changed(path, await files.removeEmptyFolder(path)),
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
      const done = await stop(access);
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
      localFolder: folder.name,
      download: () => progress,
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
        };
      },
    },
  };
};
