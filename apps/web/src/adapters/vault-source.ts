import type { Vault } from "@kushi/core/core/vault/index.ts";
import type { AsyncResult } from "@kushi/core/lib/result/index.ts";
import type { VaultSummary } from "@kushi/core/sync/http-server-vault.ts";
import type { Capabilities, VaultAdapter } from "@kushi/core/sync/capabilities.ts";

/**
 * Where the app stands when it starts. The app shows only these; how a
 * source finds out (feature checks, a remembered folder) stays inside it.
 */
export type VaultStart =
  /** This browser cannot open a folder on the computer. */
  | { readonly _tag: "Unsupported" }
  /** No vault yet: the app asks for a folder. */
  | { readonly _tag: "NoVault" }
  /**
   * The vault opened last time, which the browser must allow again before
   * it can be read (see `resume`). Only its name is known until then.
   */
  | { readonly _tag: "NeedsPermission"; readonly name: string }
  /** A vault ready to read, and what its adapter can do beyond the minimum. */
  | { readonly _tag: "Ready"; readonly vault: Vault; readonly capabilities?: Capabilities }
  /** Signed in to a Kushi server, but no vault on it chosen yet. */
  | {
      readonly _tag: "ChooseServerVault";
      readonly server: string;
      readonly vaults: readonly VaultSummary[];
    }
  /** Connected to a Kushi server last time, and it cannot be used now. */
  | { readonly _tag: "ServerTrouble"; readonly server: string; readonly trouble: ServerTrouble };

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
  readonly choose: (vault: VaultSummary) => VaultAdapter;
  /** Creates a vault named `name` on the server and opens it. */
  readonly create: (name: string) => AsyncResult<VaultAdapter, ServerRequestFailed>;
  /** Forgets the server, so the next start is in local mode: a local folder was opened. */
  readonly forget: () => void;
}

/** What came of asking for a folder. Cancelling the picker is not an error. */
export type OpenOutcome =
  | { readonly _tag: "Opened"; readonly vault: Vault }
  | { readonly _tag: "Cancelled" };

/** What came of asking the browser to allow the vault opened last time again. */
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
  /** Asks for a folder and opens it as the vault. Needs a user gesture. */
  readonly open: () => AsyncResult<OpenOutcome, OpenFailed>;
  /**
   * Asks the browser to allow the vault `start` answered `NeedsPermission`
   * for. Needs a user gesture.
   */
  readonly resume: () => Promise<ResumeOutcome>;
  /** Connecting to a Kushi server, where this app offers it. */
  readonly server?: ServerSignIn;
}
