// What the CLI needs from a Kushi server, beyond one vault's sync protocol:
// its API version, the vaults a grant reaches, and signing in.
import type { AsyncResult } from "@kushi/core/lib/result/index.ts";
import type { RequestError, ServerUnreachable, ServerVault } from "@kushi/core/sync/protocol.ts";
import type { Fetch, VaultSummary } from "@kushi/core/sync/http-server-vault.ts";

/** One Kushi server, reached with one grant. */
export type ServerClient = {
  /** The protocol version the server speaks, from `/.well-known/kushi`. */
  readonly apiVersion: () => AsyncResult<number, RequestError>;
  /** The vaults the grant reaches. */
  readonly listVaults: () => AsyncResult<readonly VaultSummary[], RequestError>;
  /** Creates a vault named `name`. */
  readonly createVault: (name: string) => AsyncResult<VaultSummary, VaultNameTaken | RequestError>;
  /**
   * The vault with that ID, over the sync protocol. Its requests go through
   * what `through` makes of the client's `fetch`, when given.
   */
  readonly vault: (id: string, through?: (fetch: Fetch) => Fetch) => ServerVault;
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

/**
 * The URL does not look like a Kushi server: its OAuth authorization server
 * metadata is missing (`status` is the HTTP status) or makes no sense
 * (`status` is undefined).
 */
export class NotKushiServer {
  readonly _tag = "NotKushiServer";
  constructor(readonly status?: number) {}
}

/** The user did not finish signing in in the browser in time. */
export class LoginTimedOut {
  readonly _tag = "LoginTimedOut";
}

/**
 * The browser came back without a code: the user denied the request, or the
 * server redirected back with `error` (an OAuth error code, when it gave one).
 */
export class AuthorizationDenied {
  readonly _tag = "AuthorizationDenied";
  constructor(readonly error: string | undefined) {}
}

/**
 * The token endpoint would not give tokens, for a code or a refresh token:
 * `status` is its HTTP status and `error` the OAuth error code, when it gave one.
 */
export class TokenRequestFailed {
  readonly _tag = "TokenRequestFailed";
  constructor(
    readonly status: number,
    readonly error: string | undefined,
  ) {}
}

/** The server did not confirm revoking a grant: `status` is its HTTP status. */
export class RevocationFailed {
  readonly _tag = "RevocationFailed";
  constructor(readonly status: number) {}
}

/** The browser came back with a state other than the one sent: not this sign-in's answer. */
export class StateMismatch {
  readonly _tag = "StateMismatch";
}

/** The CLI could not listen on a port of 127.0.0.1 for the browser to come back to. */
export class LoopbackUnavailable {
  readonly _tag = "LoopbackUnavailable";
  constructor(readonly cause: unknown) {}
}

/** Tokens to refresh that have no refresh token. */
export class NoRefreshToken {
  readonly _tag = "NoRefreshToken";
}

/** Why signing in did not work. */
export type LoginError =
  | AuthorizationDenied
  | LoginTimedOut
  | LoopbackUnavailable
  | NotKushiServer
  | ServerUnreachable
  | StateMismatch
  | TokenRequestFailed;

/** Why refreshing tokens did not work. */
export type RefreshError = NoRefreshToken | NotKushiServer | ServerUnreachable | TokenRequestFailed;

/** Why revoking a grant did not work. */
export type RevokeError = NotKushiServer | RevocationFailed | ServerUnreachable;

/** Signing in to a server and out again. */
export type Authenticator = {
  /** Signs in (in the browser, with a passkey) and gives the tokens. */
  readonly login: (origin: string) => AsyncResult<Tokens, LoginError>;
  /** New tokens for ones whose access token has run out. */
  readonly refresh: (origin: string, tokens: Tokens) => AsyncResult<Tokens, RefreshError>;
  /** Revokes the grant the tokens belong to. */
  readonly revoke: (origin: string, tokens: Tokens) => AsyncResult<void, RevokeError>;
};
