// The Local Copy (本機副本) as the Kushi server source opens it: syncing a
// vault on the server to a folder on this computer the person picks, opening
// it from that folder later (or from the server while the browser asks for
// the folder again), and stopping (停止同步). The sync itself is the Local
// Copy adapter's (local-copy.ts); the folder's files, its own (local-copy-folder.ts).
import {
  type AsyncResult,
  fromPromise,
  gen,
  mapError,
  ok,
  unreachable,
} from "@kushi/core/lib/result/index.ts";
import type { VaultSummary } from "@kushi/core/sync/http-server-vault.ts";
import type { DiagnosticId } from "@kushi/core/sync/diagnostics/index.ts";
import type { ServerVault, SyncLog, VaultAdapter } from "@kushi/core/sync/index.ts";
import type { SettingStore } from "./kushi-server-source.ts";
import type { DirectoryPicker } from "./local-vault-source.ts";
import { localCopyAdapter } from "./local-copy.ts";
import {
  pickLocalCopyFolder,
  removeLocalState,
  surveyFolder,
  writeBinding,
  writeDefaultIgnore,
} from "./local-copy-folder.ts";
import {
  type LocalCopyMemory,
  readLocalCopyRecord,
  writeLocalCopyRecord,
} from "./local-copy-memory.ts";
import { offlineAccessSetting, readOfflineAccess } from "./offline-access.ts";
import {
  type BrowserOfflineAccess,
  type RemoteStatus,
  StopSyncFailed,
  type SyncedAdapter,
  SyncToFolderFailed,
  type SyncToFolderOutcome,
} from "./remote-vault.ts";

export type LocalCopySourceOptions = {
  readonly settings: SettingStore;
  /** Where the folder each vault syncs to is remembered. */
  readonly localCopies: LocalCopyMemory;
  /** Picks a folder on this computer; undefined where the browser has no picker. */
  readonly showDirectoryPicker: DirectoryPicker["showDirectoryPicker"];
  /** `vault` on `server`, over the protocol; with `sync`, as the sync with that operation ID asks it. */
  readonly serverVault: (server: string, vault: VaultSummary, sync?: DiagnosticId) => ServerVault;
  /** Records the syncs of `vault` on `server` (診斷紀錄). */
  readonly syncLog: (server: string, vault: VaultSummary) => SyncLog;
  /** `vault` on `server` opened from the server, as it is when it syncs to no folder. */
  readonly fromServer: (server: string, vault: VaultSummary) => SyncedAdapter;
  /** How long after a change made in Kushi a Local Copy syncs (ms). */
  readonly syncDelay?: number;
  /** How often a Local Copy looks at its folder for changes made outside Kushi (ms). */
  readonly lookEvery?: number;
};

/** Syncing to the folder failed: it could not be read or written, or the server could not be used. */
const failed = (cause: unknown) => new SyncToFolderFailed(cause);

/** Whether this app may read and write `folder` now; a handle with no permission API may. */
const permissionOf = async (folder: FileSystemDirectoryHandle): Promise<PermissionState> => {
  const asked = await fromPromise(
    async () => (await folder.queryPermission?.({ mode: "readwrite" })) ?? "granted",
    (cause) => cause,
  );
  return asked._tag === "Ok" ? asked.value : "denied";
};

/** Asks the person for permission to read and write `folder` again; needs a user gesture. */
const askPermission = async (folder: FileSystemDirectoryHandle): Promise<PermissionState> => {
  const asked = await fromPromise(
    async () => (await folder.requestPermission?.({ mode: "readwrite" })) ?? "granted",
    (cause) => cause,
  );
  return asked._tag === "Ok" ? asked.value : "denied";
};

/** Waits until nothing made on `remote` waits to be sent: all of it is on the server. */
const allSent = (remote: RemoteStatus): Promise<void> =>
  new Promise((resolve) => {
    const check = () => {
      if (remote.pending() > 0) return;
      unsubscribe();
      resolve();
    };
    const unsubscribe = remote.subscribe(check);
    check();
  });

/** The Local Copies of the vaults on a Kushi server, on this device. */
export const localCopySource = (options: LocalCopySourceOptions) => {
  const { localCopies, showDirectoryPicker } = options;

  /**
   * Forgets that `vault` on `server` syncs to a folder, and keeps `access`
   * from now on: the vault opens from the server again.
   */
  const forgetFolder = async (
    server: string,
    vault: VaultSummary,
    access: BrowserOfflineAccess,
  ) => {
    // Not forgetting the handle only leaves it unused: the setting no longer says folder.
    await localCopies.forget(server, vault.id);
    writeLocalCopyRecord(options.settings, server, vault.id, undefined);
    offlineAccessSetting(options.settings, server, vault.id).write(access);
  };

  /** `vault` on `server` synced to `folder`, a folder this app may read and write. */
  const localCopyOn = (
    server: string,
    vault: VaultSummary,
    folder: FileSystemDirectoryHandle,
    uploading = false,
  ): SyncedAdapter =>
    localCopyAdapter({
      ...(uploading ? { uploading } : {}),
      stopSync: (access) =>
        gen(async function* () {
          yield* mapError(await removeLocalState(folder), (cause) => new StopSyncFailed(cause));
          await forgetFolder(server, vault, access);
          return options.fromServer(server, vault);
        }),
      name: vault.name,
      vaultId: vault.id,
      folder,
      server: options.serverVault(server, vault),
      serverFor: (sync) => options.serverVault(server, vault, sync),
      log: options.syncLog(server, vault),
      origin: server,
      offlineAccess: offlineAccessSetting(options.settings, server, vault.id),
      synced: (at) =>
        writeLocalCopyRecord(options.settings, server, vault.id, {
          folder: folder.name,
          syncedAt: at,
        }),
      ...(options.syncDelay === undefined ? {} : { syncDelay: options.syncDelay }),
      ...(options.lookEvery === undefined ? {} : { lookEvery: options.lookEvery }),
    });

  /** Syncs `vault` to `folder`, bound to it, on this device from now on. */
  const startLocalCopy = async (
    server: string,
    vault: VaultSummary,
    folder: FileSystemDirectoryHandle,
    uploading = false,
  ): Promise<SyncedAdapter> => {
    // Not remembering only costs picking it again next time: the folder still syncs now.
    await localCopies.remember(server, vault.id, folder);
    offlineAccessSetting(options.settings, server, vault.id).write("folder");
    writeLocalCopyRecord(options.settings, server, vault.id, {
      folder: folder.name,
      syncedAt: readLocalCopyRecord(options.settings, server, vault.id)?.syncedAt,
    });
    return localCopyOn(server, vault, folder, uploading);
  };

  /**
   * `folder`, holding files, offered for upload when `vault` holds none;
   * refused as NotEmpty when it does. Nothing is written until `upload`.
   */
  const offerUpload = (
    server: string,
    vault: VaultSummary,
    folder: FileSystemDirectoryHandle,
  ): AsyncResult<SyncToFolderOutcome, SyncToFolderFailed> =>
    gen(async function* () {
      const listing = yield* mapError(await options.serverVault(server, vault).list(), failed);
      if (listing.entries.some((entry) => entry.kind === "file")) {
        return { _tag: "NotEmpty", folder: folder.name } as const;
      }
      const survey = yield* mapError(await surveyFolder(folder), failed);
      return {
        _tag: "UploadExisting",
        survey: { folder: folder.name, ...survey },
        upload: () =>
          gen(async function* () {
            yield* mapError(await writeDefaultIgnore(folder), failed);
            yield* mapError(await writeBinding(folder, { server, vault: vault.id }), failed);
            return await startLocalCopy(server, vault, folder, true);
          }),
      } as const;
    });

  /**
   * Asks for a folder and syncs `vault` to it: an empty one, or one already
   * bound to this vault (by `kushi init`, or by this app before). One holding
   * files is offered for upload when the vault is empty.
   */
  const syncToFolder =
    (server: string, vault: VaultSummary) =>
    async (): AsyncResult<SyncToFolderOutcome, SyncToFolderFailed> => {
      if (showDirectoryPicker === undefined) return ok({ _tag: "Cancelled" });
      const show = showDirectoryPicker;
      return gen(async function* () {
        const outcome = yield* mapError(
          await pickLocalCopyFolder(show, { server, vault: vault.id }),
          failed,
        );
        if (outcome._tag === "HasFiles")
          return yield* await offerUpload(server, vault, outcome.folder);
        if (outcome._tag !== "Ready") return outcome;
        return {
          _tag: "Synced",
          adapter: await startLocalCopy(server, vault, outcome.folder),
        } as const;
      });
    };

  /**
   * `vault` on `server`, synced to `folder`, opened from the server while the
   * browser asks for permission to the folder again (同步暫停：需要許可).
   * Once it is given, and what was changed meanwhile is on the server, the
   * vault is read and written in the folder, which the sync brings it into.
   */
  const waitingForPermission = (
    server: string,
    vault: VaultSummary,
    folder: FileSystemDirectoryHandle,
  ): SyncedAdapter => {
    const adapter = options.fromServer(server, vault);
    const remote = adapter.vault.remote;
    let waiting = true;
    const listeners = new Set<() => void>();
    const stopWaiting = () => {
      waiting = false;
      for (const listener of listeners) listener();
    };
    return {
      ...adapter,
      vault: {
        ...adapter.vault,
        remote: {
          ...remote,
          localFolder: folder.name,
          needsPermission: () => waiting,
          allowFolder: async () => {
            if ((await askPermission(folder)) !== "granted") return undefined;
            stopWaiting();
            await allSent(remote);
            return localCopyOn(server, vault, folder);
          },
          // Without permission `.kushi/local/` stays; the folder is no longer used.
          stopSync: async (access) => {
            await forgetFolder(server, vault, access);
            remote.setOfflineAccess(access);
            stopWaiting();
            return ok(adapter);
          },
          subscribe: (listener) => {
            listeners.add(listener);
            const unsubscribe = remote.subscribe(listener);
            return () => {
              listeners.delete(listener);
              unsubscribe();
            };
          },
        },
      },
    };
  };

  /**
   * `vault` on `server` as this device keeps it: from its folder on this
   * computer when it syncs to one this app may still use, else from the
   * server. A folder that needs permission again opens from the server until
   * it is given.
   */
  const open = async (server: string, vault: VaultSummary): Promise<VaultAdapter> => {
    if (readOfflineAccess(options.settings, server, vault.id) !== "folder") {
      return options.fromServer(server, vault);
    }
    const recalled = await localCopies.recall(server, vault.id);
    const folder = recalled._tag === "Ok" ? recalled.value : undefined;
    if (folder === undefined) return options.fromServer(server, vault);
    const permission = await permissionOf(folder);
    switch (permission) {
      case "granted":
        return localCopyOn(server, vault, folder);
      case "prompt":
        return waitingForPermission(server, vault, folder);
      case "denied":
        return options.fromServer(server, vault);
      default:
        return unreachable(permission);
    }
  };

  return { syncToFolder, open };
};
