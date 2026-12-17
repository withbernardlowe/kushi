// What a vault in remote mode (遠端模式) tells the app beyond the `Vault`
// minimum: whether its server can be reached now, how its sync stands, and
// the device's switch 離線也能打開全部筆記. The app asks for it by its
// presence, never by the kind of adapter.
import type { Vault } from "@kushi/core/core/vault/index.ts";

/** Stops what a subscription started. */
export type Unsubscribe = () => void;

/** How a remote vault stands with its server, and the switches it offers. */
export interface RemoteStatus {
  /**
   * Whether the server can be reached, as far as the vault knows: its last
   * request got through and the browser has not said it went offline.
   * Offline, the vault is still read and written; renaming and moving wait.
   */
  readonly online: () => boolean;
  /** How many changes made here wait to be sent to the server (待送). */
  readonly pending: () => number;
  /** Whether changes are being sent or the file list brought up to date now. */
  readonly syncing: () => boolean;
  /** When the vault last matched the server with nothing waiting; undefined before that. */
  readonly lastSynced: () => Date | undefined;
  /** The server's origin, where it is known. */
  readonly server: string | undefined;
  /** Whether this device keeps every note's text, so any opens offline (預設關閉). */
  readonly offlineAll: () => boolean;
  /** Turns 離線也能打開全部筆記 on or off for this device. */
  readonly setOfflineAll: (on: boolean) => void;
  /** Calls `listener` whenever anything above may have changed. */
  readonly subscribe: (listener: () => void) => Unsubscribe;
}

/** A vault in remote mode. */
export type RemoteVault = Vault & { readonly remote: RemoteStatus };

const isRemote = (vault: Vault): vault is RemoteVault => "remote" in vault;

/** The remote status of `vault`; undefined for a vault that is not remote (a local folder). */
export const remoteOf = (vault: Vault): RemoteStatus | undefined =>
  isRemote(vault) ? vault.remote : undefined;
