import { useCallback, useSyncExternalStore } from "react";
import type { Vault } from "@kushi/core/core/vault/index.ts";
import {
  type OfflineAccess,
  type Progress,
  remoteOf,
  type RemoteStatus,
} from "../../adapters/remote-vault.ts";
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
  readonly offlineAccess: OfflineAccess;
  readonly setOfflineAccess: (access: OfflineAccess) => void;
  /** Syncs the vault to a folder on this computer; absent where the browser cannot. */
  readonly syncToFolder?: NonNullable<RemoteStatus["syncToFolder"]>;
  /** The folder on this computer the vault syncs to, by name; undefined when none. */
  readonly localFolder?: string;
  /** How far the first download into that folder has gone, while it goes on. */
  readonly download?: Progress;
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
        ].join(" "),
  );
  if (remote === undefined || snapshot === "") return undefined;
  const download = remote.download?.();
  return {
    online: remote.online(),
    pending: remote.pending(),
    syncing: remote.syncing(),
    lastSynced: remote.lastSynced(),
    server: remote.server,
    offlineAccess: remote.offlineAccess(),
    setOfflineAccess: remote.setOfflineAccess,
    ...(remote.syncToFolder === undefined ? {} : { syncToFolder: remote.syncToFolder }),
    ...(remote.localFolder === undefined ? {} : { localFolder: remote.localFolder }),
    ...(download === undefined ? {} : { download }),
  };
};

/**
 * Whether renaming and moving must wait: the open vault is remote and
 * offline, with no folder on the computer to rename in (ADR 0011). A Local
 * Copy renames in its folder, rewriting links there, and sends the moves
 * once back online.
 */
export const useMovingWaits = (): boolean => {
  const remote = useRemoteStatus(useVault());
  return remote?.online === false && remote.localFolder === undefined;
};

/** Why renaming and moving are off, as the menu and the notice say it. */
export const OFFLINE_RENAME = "離線時無法改名";
