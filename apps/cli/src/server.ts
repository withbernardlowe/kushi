// What the CLI needs from a Kushi server, beyond one vault's sync protocol:
// its API version, the vaults a grant reaches, and signing in.
import type { AsyncResult } from "@kushi/core/lib/result/index.ts";
import type { RequestError, ServerVault } from "@kushi/core/sync/protocol.ts";
import type { VaultSummary } from "@kushi/core/sync/http-server-vault.ts";

/** One Kushi server, reached with one grant. */
export type ServerClient = {
  /** The protocol version the server speaks, from `/.well-known/kushi`. */
  readonly apiVersion: () => AsyncResult<number, RequestError>;
  /** The vaults the grant reaches. */
  readonly listVaults: () => AsyncResult<readonly VaultSummary[], RequestError>;
  /** Creates a vault named `name`. */
  readonly createVault: (name: string) => AsyncResult<VaultSummary, VaultNameTaken | RequestError>;
  /** The vault with that ID, over the sync protocol. */
  readonly vault: (id: string) => ServerVault;
};

/** The server already has a vault by that name. */
export class VaultNameTaken {
  readonly _tag = "VaultNameTaken";
  constructor(readonly name: string) {}
}

/** Opens the server at `origin`, sending the access token `accessToken` gives. */
export type OpenServer = (origin: string, accessToken: () => Promise<string>) => ServerClient;

/** What a sign-in gives: the tokens to keep in the user's config folder. */
export type Tokens = {
  readonly accessToken: string;
  readonly refreshToken?: string;
  /** When the access token stops working, in milliseconds since the epoch. */
  readonly expiresAt?: number;
};

/** Signing in, refreshing or signing out did not work. */
export class AuthFailed {
  readonly _tag = "AuthFailed";
  constructor(readonly reason: string) {}
}

/** Signing in to a server and out again. */
export type Authenticator = {
  /** Signs in (in the browser, with a passkey) and gives the tokens. */
  readonly login: (origin: string) => AsyncResult<Tokens, AuthFailed>;
  /** New tokens for ones whose access token has run out. */
  readonly refresh: (origin: string, tokens: Tokens) => AsyncResult<Tokens, AuthFailed>;
  /** Revokes the grant the tokens belong to. */
  readonly revoke: (origin: string, tokens: Tokens) => AsyncResult<void, AuthFailed>;
};
