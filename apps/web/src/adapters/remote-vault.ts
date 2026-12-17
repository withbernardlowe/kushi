// What a vault in remote mode (遠端模式) tells the app beyond the `Vault`
// minimum: whether its server can be reached now, and how much of it this
// device keeps (離線存取). The app asks for it by its presence, never by the
// kind of adapter.
import type { Vault } from "@kushi/core/core/vault/index.ts";

/** Stops what a subscription started. */
export type Unsubscribe = () => void;

/**
 * Offline Access (離線存取): how much of a remote vault this device keeps.
 * `opened`, the notes opened (the local cache, 本機快取), is the default;
 * `browser` keeps every note's text in this browser.
 */
export type OfflineAccess = "opened" | "browser";

/** How a remote vault stands with its server, and the settings it offers. */
export interface RemoteStatus {
  /**
   * Whether the server can be reached, as far as the vault knows: its last
   * request got through and the browser has not said it went offline.
   * Offline, the vault is still read and written; renaming and moving wait.
   */
  readonly online: () => boolean;
  /** How much of the vault this device keeps, for opening notes offline. */
  readonly offlineAccess: () => OfflineAccess;
  /** Sets how much of the vault this device keeps, and keeps that much from now on. */
  readonly setOfflineAccess: (access: OfflineAccess) => void;
  /** Calls `listener` whenever `online` or `offlineAccess` may have changed. */
  readonly subscribe: (listener: () => void) => Unsubscribe;
}

/** A vault in remote mode. */
export type RemoteVault = Vault & { readonly remote: RemoteStatus };

const isRemote = (vault: Vault): vault is RemoteVault => "remote" in vault;

/** The remote status of `vault`; undefined for a vault that is not remote (a local folder). */
export const remoteOf = (vault: Vault): RemoteStatus | undefined =>
  isRemote(vault) ? vault.remote : undefined;
