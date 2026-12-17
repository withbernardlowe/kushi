import type { LocalCopyRecord } from "./local-copy-memory.ts";
import type { Vault } from "@kushi/core/core/vault/index.ts";
import type { AsyncResult } from "@kushi/core/lib/result/index.ts";
import type { VaultSummary } from "@kushi/core/sync/http-server-vault.ts";
import type { Capabilities, VaultAdapter } from "@kushi/core/sync/capabilities.ts";
import type { BrowserOfflineAccess, OfflineAccess } from "./remote-vault.ts";

/**
 * Where the app stands when it starts: the vault opened last time, ready to
 * read, or the vault list (筆記庫清單) to pick one from. The app shows only
 * these; how a source finds out (feature checks, a remembered folder, the
 * server signed in to) stays inside it.
 */
export type VaultStart =
  /** A vault ready to read, and what its adapter can do beyond the minimum. */
  | { readonly _tag: "Ready"; readonly vault: Vault; readonly capabilities?: Capabilities }
  | { readonly _tag: "List"; readonly list: VaultList };

/** A folder on this computer the app remembers, by its name: the browser gives no path. */
export type LocalFolder = { readonly id: string; readonly name: string };

/**
 * A vault on the Kushi server signed in to, with how much of it this device
 * keeps; synced to a folder on this computer, that folder's name and when
 * it last synced.
 */
export type ServerVaultRow = VaultSummary & {
  readonly offlineAccess: OfflineAccess;
  readonly localCopy?: LocalCopyRecord;
};

/** The Kushi server signed in to: its vaults, or why it cannot be used now. */
export type ServerVaults =
  | {
      readonly _tag: "SignedIn";
      readonly server: string;
      readonly vaults: readonly ServerVaultRow[];
    }
  | { readonly _tag: "Trouble"; readonly server: string; readonly trouble: ServerTrouble };

/** Every vault this device knows of, as the vault list shows them. */
export type VaultList = {
  /** Whether this browser can open a folder on the computer. */
  readonly canOpenFolders: boolean;
  /** The folders on this computer opened before, in the order first opened. */
  readonly folders: readonly LocalFolder[];
  /** The Kushi server signed in to; undefined when none is. */
  readonly server?: ServerVaults;
};

/**
 * Why a Kushi server cannot be used: it speaks an older protocol than this
 * Kushi (outdatedServer) or a newer one (outdatedApp), it cannot be reached,
 * or it no longer accepts this device's sign-in.
 */
export type ServerTrouble = "outdatedServer" | "outdatedApp" | "unreachable" | "signedOut";

/** What stopped a sign-in before it left for the server. */
export class SignInFailed {
  readonly _tag = "SignInFailed";
  constructor(readonly reason: "invalidAddress" | Exclude<ServerTrouble, "signedOut">) {}
}

/** A request to the Kushi server failed while choosing or creating a vault. */
export class ServerRequestFailed {
  readonly _tag = "ServerRequestFailed";
  constructor(readonly cause: unknown) {}
}

/**
 * Remote mode on a Kushi server (遠端模式): signing in, then choosing the
 * vault. `start` comes back to the server signed in to last time.
 */
export interface ServerSignIn {
  /** The address the sign-in form starts with: this app's own origin, which may be a server too. */
  readonly suggestedAddress: string;
  /**
   * Checks the server at `address` and sends the browser to its sign-in
   * page; the page comes back to the app, and `start` finishes the sign-in.
   */
  readonly signIn: (address: string) => AsyncResult<void, SignInFailed>;
  /** Opens `vault` on the server signed in to, and remembers it for next time. */
  readonly choose: (vault: VaultSummary) => Promise<VaultAdapter>;
  /** Creates a vault named `name` on the server and opens it. */
  readonly create: (name: string) => AsyncResult<VaultAdapter, ServerRequestFailed>;
  /** Whether this browser can sync a vault to a folder on the computer (同步到電腦上的目錄). */
  readonly canSyncToFolder: boolean;
  /**
   * Sets how much of `vault` on the server signed in to this device keeps,
   * between the two kept in the browser. Syncing to a folder, or stopping,
   * goes through the open vault (`RemoteStatus`): it picks the folder, or
   * asks first.
   */
  readonly setOfflineAccess: (vault: VaultSummary, access: BrowserOfflineAccess) => void;
}

/** What came of asking for a folder. Cancelling the picker is not an error. */
export type OpenOutcome =
  | { readonly _tag: "Opened"; readonly vault: Vault }
  | { readonly _tag: "Cancelled" };

/**
 * What came of opening a folder opened before, asking the browser to allow
 * it again where it must.
 */
export type ResumeOutcome =
  | { readonly _tag: "Resumed"; readonly vault: Vault }
  /** The person said no, or the browser would not ask: they can try again. */
  | { readonly _tag: "Denied" }
  /** The folder was deleted or moved: there is nothing to come back to. */
  | { readonly _tag: "Gone" };

/** The browser refused to open the folder picker, or it failed. */
export class OpenFailed {
  readonly _tag = "OpenFailed";
  constructor(readonly cause: unknown) {}
}

/**
 * How the app gets its vault: the app is handed one (see `createAppRouter`),
 * so tests and `?fake-vault` use an in-memory vault instead of a real folder.
 */
export interface VaultSource {
  readonly start: () => Promise<VaultStart>;
  /** Every vault this device knows of, for the vault list. */
  readonly list: () => Promise<VaultList>;
  /** Asks for a folder and opens it as the vault. Needs a user gesture. */
  readonly open: () => AsyncResult<OpenOutcome, OpenFailed>;
  /**
   * Opens the folder `id` of the list, asking the browser to allow it again
   * where it must. Needs a user gesture.
   */
  readonly openFolder: (id: string) => Promise<ResumeOutcome>;
  /** Connecting to a Kushi server, where this app offers it. */
  readonly server?: ServerSignIn;
}
