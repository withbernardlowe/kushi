import { useCallback, useSyncExternalStore } from "react";
import type { Vault } from "@kushi/core/core/vault/index.ts";
import { remoteOf, type RemoteStatus } from "../../adapters/remote-vault.ts";
import { useVault } from "./vault-context.ts";

/** What the screen shows of a remote vault: the connection, and 離線也能打開全部筆記. */
export type RemoteView = {
  readonly online: boolean;
  readonly offlineAll: boolean;
  readonly setOfflineAll: (on: boolean) => void;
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
    remote === undefined ? "" : `${remote.online()} ${remote.offlineAll()}`,
  );
  if (remote === undefined || snapshot === "") return undefined;
  return {
    online: remote.online(),
    offlineAll: remote.offlineAll(),
    setOfflineAll: remote.setOfflineAll,
  };
};

/** Whether renaming and moving must wait: the open vault is remote and offline. */
export const useMovingWaits = (): boolean => useRemoteStatus(useVault())?.online === false;

/** Why renaming and moving are off, as the menu and the notice say it. */
export const OFFLINE_RENAME = "離線時無法改名";
