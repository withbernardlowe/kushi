import { useCallback, useSyncExternalStore } from "react";
import type { NotePath, Vault } from "@kushi/core/core/vault/index.ts";
import type { UnsyncedFile } from "@kushi/core/sync/index.ts";
import {
  type OfflineAccess,
  type Progress,
  remoteOf,
  type RemoteStatus,
} from "../../adapters/remote-vault.ts";
import type { Notices } from "../notice/notices.ts";
import { useVault } from "./vault-context.ts";

/**
 * What the screen shows of a remote vault: the connection, how its sync
 * stands, and 離線存取 on this device.
 */
export type RemoteView = {
  readonly online: boolean;
  /** How many changes wait to be sent. */
  readonly pending: number;
  readonly syncing: boolean;
  readonly lastSynced: Date | undefined;
  /** The server's origin, where it is known. */
  readonly server: string | undefined;
  /** The vault's ID on that server, where it is known. */
  readonly vaultId?: string;
  readonly offlineAccess: OfflineAccess;
  readonly setOfflineAccess: (access: OfflineAccess) => void;
  /** Syncs the vault to a folder on this computer; absent where the browser cannot. */
  readonly syncToFolder?: NonNullable<RemoteStatus["syncToFolder"]>;
  /** The folder on this computer the vault syncs to, by name; undefined when none. */
  readonly localFolder?: string;
  /** How far the first download into that folder has gone, while it goes on. */
  readonly download?: Progress;
  /** How far a sync after the first has gone, while it goes on. */
  readonly transfer?: Progress;
  /** Whether that folder waits for the browser's permission again (同步暫停：需要許可). */
  readonly needsPermission?: boolean;
  /** Asks for that folder again; the vault read and written there once allowed. */
  readonly allowFolder?: NonNullable<RemoteStatus["allowFolder"]>;
  /** Stops syncing to that folder (停止同步); absent when the vault syncs to none. */
  readonly stopSync?: NonNullable<RemoteStatus["stopSync"]>;
  /** The files the last sync to that folder left unsynced (沒同步的檔案), and why. */
  readonly unsynced?: readonly UnsyncedFile[];
  /** When the files the server failed on are tried again; absent when none wait. */
  readonly retryAt?: Date;
  /** Syncs now, not waiting for the next try (現在再試). */
  readonly retryNow?: () => void;
};

const noSubscription = () => () => undefined;

/**
 * `vault`'s remote status, kept current; undefined when the vault is not
 * remote (a folder on this computer), which is always online.
 */
export const useRemoteStatus = (vault: Vault): RemoteView | undefined => {
  const remote: RemoteStatus | undefined = remoteOf(vault);
  const subscribe = useCallback(
    (listener: () => void) => remote?.subscribe(listener) ?? noSubscription(),
    [remote],
  );
  // One string, so the snapshot compares equal while nothing changed.
  const snapshot = useSyncExternalStore(subscribe, () =>
    remote === undefined
      ? ""
      : [
          remote.online(),
          remote.pending(),
          remote.syncing(),
          remote.lastSynced()?.getTime(),
          remote.offlineAccess(),
          remote.download?.()?.done,
          remote.download?.()?.total,
          remote.transfer?.()?.done,
          remote.transfer?.()?.total,
          remote.needsPermission?.(),
          JSON.stringify(remote.unsynced?.() ?? []),
          remote.retryAt?.()?.getTime(),
        ].join(" "),
  );
  if (remote === undefined || snapshot === "") return undefined;
  const download = remote.download?.();
  const transfer = remote.transfer?.();
  const unsynced = remote.unsynced?.();
  const retryAt = remote.retryAt?.();
  return {
    online: remote.online(),
    pending: remote.pending(),
    syncing: remote.syncing(),
    lastSynced: remote.lastSynced(),
    server: remote.server,
    ...(remote.vaultId === undefined ? {} : { vaultId: remote.vaultId }),
    offlineAccess: remote.offlineAccess(),
    setOfflineAccess: remote.setOfflineAccess,
    ...(remote.syncToFolder === undefined ? {} : { syncToFolder: remote.syncToFolder }),
    ...(remote.localFolder === undefined ? {} : { localFolder: remote.localFolder }),
    ...(download === undefined ? {} : { download }),
    ...(transfer === undefined ? {} : { transfer }),
    ...(remote.needsPermission?.() === true ? { needsPermission: true } : {}),
    ...(remote.allowFolder === undefined ? {} : { allowFolder: remote.allowFolder }),
    ...(remote.stopSync === undefined ? {} : { stopSync: remote.stopSync }),
    ...(unsynced === undefined || unsynced.length === 0 ? {} : { unsynced }),
    ...(retryAt === undefined ? {} : { retryAt }),
    ...(remote.retryNow === undefined ? {} : { retryNow: remote.retryNow }),
  };
};

/** Why renaming and moving are off, as the menu and the notice say it. */
export const OFFLINE_RENAME = "離線時無法改名";

/**
 * Why renaming and moving must wait, as menus say it; undefined while they
 * need not. They wait when the vault (`remote`, undefined for a folder on
 * this computer) is remote and offline, with no folder on the computer to
 * rename in (ADR 0011). A Local Copy renames in its folder, rewriting links
 * there, and sends the moves once back online.
 */
export const renamingOff = (remote: RemoteView | undefined): string | undefined =>
  remote?.online === false && remote.localFolder === undefined ? OFFLINE_RENAME : undefined;

/** Whether renaming and moving in the open vault must wait (`renamingOff`). */
export const useMovingWaits = (): boolean => renamingOff(useRemoteStatus(useVault())) !== undefined;

/** Says renaming and moving wait for the connection, in a notice that goes by itself. */
export const showMovingWaits = (notices: Notices): void =>
  notices.show({ key: "offline-rename", tone: "info", text: `${OFFLINE_RENAME}。` });

/** Why creating an integration key is off, as the menu says it. */
export const OFFLINE_NEW_KEY = "離線時無法建立整合金鑰";

/**
 * Where a vault on a Kushi server makes integration keys: the account
 * page's address with the form for a new key filled in for an entry, and
 * whether the server cannot be reached now.
 */
export type NewKeyPage = {
  readonly address: (path: NotePath, folder: boolean) => string;
  readonly offline: boolean;
};

/**
 * The account page on `server`, its form for a new integration key filled
 * in for the file or folder at `path` in the vault `vaultId`.
 */
export const newKeyAddress = (
  server: string,
  vaultId: string,
  path: NotePath,
  folder: boolean,
): string => {
  const address = new URL("/account", server);
  address.search = new URLSearchParams({
    vault: vaultId,
    reach: folder ? "folder" : "file",
    path,
  }).toString();
  return address.href;
};

/**
 * Where the open vault makes integration keys; undefined when it is not on
 * a Kushi server (a folder on this computer), which has none.
 */
export const useNewKeyPage = (): NewKeyPage | undefined => {
  const remote = useRemoteStatus(useVault());
  const server = remote?.server;
  const vaultId = remote?.vaultId;
  if (remote === undefined || server === undefined || vaultId === undefined) return undefined;
  return {
    address: (path, folder) => newKeyAddress(server, vaultId, path, folder),
    offline: !remote.online,
  };
};
