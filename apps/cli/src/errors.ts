// What can go wrong running a `kushi` command, as one flat union. Errors from
// core and from signing in carry no server origin; `fromRequestError`,
// `fromLoginError` and `fromRevokeError` turn them into these classes where
// the CLI calls them. Only
// `describe`, at the very end of a command, turns one into words and an exit
// code: the exit codes are a promise to the scripts calling `kushi`.
import { match, unreachable } from "@kushi/core/lib/result/index.ts";
import type { LocalFolderFailed } from "@kushi/core/sync/local-folder.ts";
import type { MirrorError, UnsyncedFile, UnsyncedReason } from "@kushi/core/sync/mirror.ts";
import { API_VERSION, type RequestError } from "@kushi/core/sync/protocol.ts";
import type { LoginError, LoopbackUnavailable, RevokeError } from "./server.ts";
import type { StoreFailed } from "./store.ts";

// Usage (exit code 2) ----------------------------------------------------------

/** An argument the command needs was not given. */
export class MissingArgument {
  readonly _tag = "MissingArgument";
  constructor(readonly what: "serverUrl" | "folder" | "query" | "vaultOrCreate") {}
}

/** A server URL that is not an http(s) URL. */
export class NotAUrl {
  readonly _tag = "NotAUrl";
  constructor(readonly url: string) {}
}

/** The options could not be parsed: `cause` is what `parseArgs` threw. */
export class BadOptions {
  readonly _tag = "BadOptions";
  constructor(readonly cause: unknown) {}
}

/** `--interval` is not a positive number of seconds. */
export class BadInterval {
  readonly _tag = "BadInterval";
  constructor(readonly value: string) {}
}

export class UnknownCommand {
  readonly _tag = "UnknownCommand";
  constructor(readonly command: string) {}
}

// Needs a person to look (exit code 1) ---------------------------------------

/** The server has no vault by that ID or name, or the grant does not reach it. */
export class VaultNotFound {
  readonly _tag = "VaultNotFound";
  constructor(
    readonly origin: string,
    readonly vault: string,
  ) {}
}

/** The grant reaches no vault on the server. */
export class NoVaults {
  readonly _tag = "NoVaults";
  constructor(readonly origin: string) {}
}

/** The server already has a vault by the name `kushi import --create` gave. */
export class VaultNameExists {
  readonly _tag = "VaultNameExists";
  constructor(
    readonly origin: string,
    readonly name: string,
  ) {}
}

/** Asked which vault to bind, the user picked none. */
export class NoVaultChosen {
  readonly _tag = "NoVaultChosen";
}

/** The folder is bound to no vault. */
export class NotBound {
  readonly _tag = "NotBound";
  constructor(readonly folder: string) {}
}

/** The browser did not come back in time. */
export class SignInTimedOut {
  readonly _tag = "SignInTimedOut";
  constructor(readonly origin: string) {}
}

/** The URL does not look like a Kushi server: `status` is the HTTP status of its OAuth metadata. */
export class NotAKushiServer {
  readonly _tag = "NotAKushiServer";
  constructor(
    readonly origin: string,
    readonly status: number | undefined,
  ) {}
}

/** The user or the server turned the sign-in down: `error` is the OAuth error code. */
export class SignInDenied {
  readonly _tag = "SignInDenied";
  constructor(
    readonly origin: string,
    readonly error: string | undefined,
  ) {}
}

/** The browser came back with another sign-in's answer. */
export class SignInMismatched {
  readonly _tag = "SignInMismatched";
  constructor(readonly origin: string) {}
}

/** The server would not give tokens for the code. */
export class TokenExchangeFailed {
  readonly _tag = "TokenExchangeFailed";
  constructor(
    readonly origin: string,
    readonly status: number,
    readonly error: string | undefined,
  ) {}
}

/** The server answered the request to revoke a grant with HTTP `status`, not a confirmation. */
export class RevocationRefused {
  readonly _tag = "RevocationRefused";
  constructor(
    readonly origin: string,
    readonly status: number,
  ) {}
}

/** Why the server could not be told to revoke a grant. */
export type RevokeFailure = NotAKushiServer | RevocationRefused | StoreFailed | Unreachable;

/**
 * `kushi logout` deleted the local tokens, but the server did not confirm
 * revoking the grant: `reason` is why, the tokens unreadable or the server's
 * answer. Exit code 1 whatever the reason: the tokens are gone, so trying
 * again cannot help; the account page can still revoke the grant.
 */
export class NotRevoked {
  readonly _tag = "NotRevoked";
  constructor(
    readonly origin: string,
    readonly reason: RevokeFailure,
  ) {}
}

/**
 * A sync went through, but not every file synced: too large for the server,
 * or the server failed on it. Exit code 1 when any is too large (a person has
 * to shrink, delete or exclude it); 4 when the server failed on all of them
 * (trying again later can help).
 */
export class NotAllSynced {
  readonly _tag = "NotAllSynced";
  constructor(readonly files: readonly UnsyncedFile[]) {}
}

// Sign in again (exit code 3) --------------------------------------------------

/** No tokens for the server: the user never signed in there, or signed out. */
export class NotSignedIn {
  readonly _tag = "NotSignedIn";
  constructor(readonly origin: string) {}
}

/** The token file for the server is there but cannot be read. */
export class TokensUnreadable {
  readonly _tag = "TokensUnreadable";
  constructor(
    readonly origin: string,
    readonly file: string,
    readonly cause: unknown,
  ) {}
}

/** The server no longer accepts the token: expired or revoked (HTTP 401). */
export class SignInExpired {
  readonly _tag = "SignInExpired";
  constructor(readonly origin: string) {}
}

/** The grant does not reach the vault, or lacks the scope (HTTP 403). */
export class GrantRefused {
  readonly _tag = "GrantRefused";
  constructor(
    readonly origin: string,
    readonly vault: string | undefined,
  ) {}
}

// Try again later (exit code 4) --------------------------------------------------

export class Unreachable {
  readonly _tag = "Unreachable";
  constructor(
    readonly origin: string,
    readonly cause: unknown,
  ) {}
}

/** The server answered with HTTP `status`, a 5xx: it failed on its side. */
export class ServerError {
  readonly _tag = "ServerError";
  constructor(
    readonly origin: string,
    readonly status: number,
  ) {}
}

// Update (exit code 5) -----------------------------------------------------------

/** The server speaks API version `server`, which this CLI does not. */
export class Incompatible {
  readonly _tag = "Incompatible";
  constructor(
    readonly origin: string,
    readonly server: number,
  ) {}
}

export type CliError =
  | BadInterval
  | BadOptions
  | GrantRefused
  | Incompatible
  | LocalFolderFailed
  | LoopbackUnavailable
  | MissingArgument
  | NotAllSynced
  | NoVaultChosen
  | NoVaults
  | NotAKushiServer
  | NotAUrl
  | NotBound
  | NotRevoked
  | NotSignedIn
  | RevocationRefused
  | ServerError
  | SignInDenied
  | SignInExpired
  | SignInMismatched
  | SignInTimedOut
  | StoreFailed
  | TokenExchangeFailed
  | TokensUnreadable
  | UnknownCommand
  | Unreachable
  | VaultNameExists
  | VaultNotFound;

/** A request to the server at `origin` failed; `vault` is the vault it was about, if one. */
export const fromRequestError = (
  origin: string,
  error: RequestError,
  vault?: string,
): GrantRefused | Incompatible | ServerError | SignInExpired | Unreachable => {
  switch (error._tag) {
    case "Unauthenticated":
      return new SignInExpired(origin);
    case "Forbidden":
      return new GrantRefused(origin, vault);
    case "IncompatibleApiVersion":
      return new Incompatible(origin, error.server);
    case "ServerUnreachable":
      return new Unreachable(origin, error.cause);
    case "ServerFailed":
      return new ServerError(origin, error.status);
    default:
      return unreachable(error);
  }
};

/** A sync with the vault `vault` on the server at `origin` stopped. */
export const fromMirrorError = (origin: string, error: MirrorError, vault: string) =>
  error._tag === "LocalFolderFailed" ? error : fromRequestError(origin, error, vault);

/** Signing in to the server at `origin` failed. */
export const fromLoginError = (origin: string, error: LoginError): CliError => {
  switch (error._tag) {
    case "AuthorizationDenied":
      return new SignInDenied(origin, error.error);
    case "LoginTimedOut":
      return new SignInTimedOut(origin);
    case "LoopbackUnavailable":
      return error;
    case "NotKushiServer":
      return new NotAKushiServer(origin, error.status);
    case "ServerUnreachable":
      return new Unreachable(origin, error.cause);
    case "StateMismatch":
      return new SignInMismatched(origin);
    case "TokenRequestFailed":
      return new TokenExchangeFailed(origin, error.status, error.error);
    default:
      return unreachable(error);
  }
};

/** Revoking the grant on the server at `origin` failed. */
export const fromRevokeError = (
  origin: string,
  error: RevokeError,
): NotAKushiServer | RevocationRefused | Unreachable => {
  switch (error._tag) {
    case "NotKushiServer":
      return new NotAKushiServer(origin, error.status);
    case "RevocationFailed":
      return new RevocationRefused(origin, error.status);
    case "ServerUnreachable":
      return new Unreachable(origin, error.cause);
    default:
      return unreachable(error);
  }
};

/** A size in bytes as megabytes, to one decimal at most: 120 MB, 1.5 MB. */
const megabytes = (bytes: number): string =>
  `${(bytes / 1_000_000).toLocaleString("zh-TW", { maximumFractionDigits: 1 })} MB`;

const describeReason = (reason: UnsyncedReason): string => {
  switch (reason._tag) {
    case "TooLarge":
      return `${megabytes(reason.size)}，超過 ${megabytes(reason.limit)} 的上限`;
    case "ServerFailed":
      return "伺服器出錯，下次同步再試";
    default:
      return unreachable(reason);
  }
};

const graphemes = new Intl.Segmenter("zh-TW", { granularity: "grapheme" });

/** Columns a terminal gives `text`: two for each wide (CJK) character. */
const columns = (text: string): number =>
  Array.from(graphemes.segment(text)).reduce((sum, { segment }) => {
    const code = segment.codePointAt(0) ?? 0;
    const wide =
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe4f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x20000 && code <= 0x3fffd);
    return sum + (wide ? 2 : 1);
  }, 0);

/** The files that did not sync, one a line, each with why: the reasons lined up in a column. */
export const describeUnsynced = (files: readonly UnsyncedFile[]): string => {
  const width = Math.max(...files.map((file) => columns(file.path)));
  const lines = files.map(
    ({ path, reason }) =>
      `  ${path}${" ".repeat(width - columns(path) + 4)}${describeReason(reason)}`,
  );
  return [`${files.length} 個檔案沒同步：`, ...lines].join("\n");
};

const MISSING: Record<MissingArgument["what"], string> = {
  serverUrl: "少了伺服器網址。",
  folder: "少了目錄。",
  query: "少了要搜尋的文字。",
  vaultOrCreate: "import 需要 --vault 或 --create。",
};

/** An exit code: what a script calling `kushi` should do next. See the usage text. */
export type ExitCode = 1 | 2 | 3 | 4 | 5;

/** The message to print for an error, and the exit code to end with. */
export type Described = { readonly message: string; readonly code: ExitCode };

/** How to describe each kind of `CliError`: leaving one out fails type checking. */
export type Descriptions = {
  readonly [K in CliError["_tag"]]: (error: Extract<CliError, { readonly _tag: K }>) => Described;
};

const DESCRIPTIONS: Descriptions = {
  MissingArgument: ({ what }) => ({ message: MISSING[what], code: 2 }),
  NotAUrl: ({ url }) => ({ message: `「${url}」不是網址。`, code: 2 }),
  BadOptions: ({ cause }) => ({
    message: cause instanceof Error ? cause.message : String(cause),
    code: 2,
  }),
  BadInterval: ({ value }) => ({ message: `--interval 要是正數秒，不是「${value}」。`, code: 2 }),
  UnknownCommand: ({ command }) => ({ message: `沒有「${command}」這個指令。`, code: 2 }),

  VaultNotFound: ({ origin, vault }) => ({
    message: `${origin} 上找不到筆記庫「${vault}」，或這個授權碰不到它。`,
    code: 1,
  }),
  NoVaults: ({ origin }) => ({ message: `這個授權在 ${origin} 上碰不到任何筆記庫。`, code: 1 }),
  VaultNameExists: ({ origin, name }) => ({
    message: `${origin} 上已經有叫「${name}」的筆記庫。`,
    code: 1,
  }),
  NoVaultChosen: () => ({ message: "沒有選筆記庫。", code: 1 }),
  NotBound: ({ folder }) => ({
    message: `${folder} 還沒綁定筆記庫，請先執行 kushi init 或 kushi import。`,
    code: 1,
  }),
  StoreFailed: ({ file, cause }) => ({ message: `讀寫 ${file} 失敗：${String(cause)}`, code: 1 }),
  LocalFolderFailed: ({ path, cause }) => ({
    message: `讀寫本機的 ${path} 失敗：${String(cause)}`,
    code: 1,
  }),
  SignInTimedOut: ({ origin }) => ({
    message: `等太久，登入 ${origin} 沒有完成。可以再執行一次 kushi login ${origin}`,
    code: 1,
  }),
  NotAKushiServer: ({ origin, status }) => ({
    message:
      status === undefined
        ? `${origin} 不像是 Kushi 伺服器：它的 OAuth 設定讀不懂。`
        : `${origin} 不像是 Kushi 伺服器：讀不到它的 OAuth 設定（HTTP ${status}）。`,
    code: 1,
  }),
  SignInDenied: ({ origin, error: code }) => ({
    message: `登入 ${origin} 的授權被拒絕了${code === undefined ? "" : `（${code}）`}。`,
    code: 1,
  }),
  SignInMismatched: ({ origin }) => ({
    message: `登入 ${origin} 失敗：瀏覽器帶回的不是這次登入的回應。可以再執行一次 kushi login ${origin}`,
    code: 1,
  }),
  TokenExchangeFailed: ({ origin, status, error: code }) => ({
    message: `登入 ${origin} 失敗：換不到 token（HTTP ${status}${code === undefined ? "" : ` ${code}`}）。`,
    code: 1,
  }),
  LoopbackUnavailable: ({ cause }) => ({
    message: `登入失敗：開不了本機的連接埠讓瀏覽器回來（${String(cause)}）。`,
    code: 1,
  }),
  RevocationRefused: ({ origin, status }) => ({
    message: `${origin} 沒有確認撤銷授權（HTTP ${status}）。`,
    code: 1,
  }),
  NotRevoked: ({ origin, reason }) => ({
    message:
      `已刪除本機的 token，但沒能請 ${origin} 撤銷授權：${describe(reason).message}\n` +
      `可以到 ${origin} 的帳號頁撤銷這個授權。`,
    code: 1,
  }),

  NotAllSynced: ({ files }) => ({
    message: describeUnsynced(files),
    code: files.some((file) => file.reason._tag === "TooLarge") ? 1 : 4,
  }),

  NotSignedIn: ({ origin }) => ({
    message: `還沒登入 ${origin}，請先執行 kushi login ${origin}`,
    code: 3,
  }),
  TokensUnreadable: ({ origin, file, cause }) => ({
    message: `讀不了 ${origin} 的 token 檔 ${file}（${String(cause)}），請重新執行 kushi login ${origin}`,
    code: 3,
  }),
  SignInExpired: ({ origin }) => ({
    message: `${origin} 的登入已失效（過期或已撤銷），請重新執行 kushi login ${origin}`,
    code: 3,
  }),
  GrantRefused: ({ origin, vault }) => ({
    message:
      vault === undefined
        ? `這個授權在 ${origin} 上沒有需要的權限。請重新執行 kushi login ${origin}，授予需要的權限。`
        : `這個授權碰不到 ${origin} 上的筆記庫 ${vault}，或沒有這個權限。` +
          `請重新執行 kushi login ${origin}，並在授權頁勾選這個筆記庫。`,
    code: 3,
  }),

  Unreachable: ({ origin, cause }) => ({
    message: `連不到 ${origin}（${String(cause)}），可以稍後再試。`,
    code: 4,
  }),
  ServerError: ({ origin, status }) => ({
    message: `${origin} 出錯了（HTTP ${status}），可以稍後再試。`,
    code: 4,
  }),

  Incompatible: ({ origin, server }) => ({
    message:
      server > API_VERSION
        ? `${origin} 的 API 版本是 ${server}，這個 kushi 只支援到 ${API_VERSION}。請更新 kushi。`
        : `${origin} 的 API 版本是 ${server}，太舊了，這個 kushi 需要 ${API_VERSION}。請更新伺服器。`,
    code: 5,
  }),
};

/** The message to print for `error`, and the exit code to end with. */
export const describe = (error: CliError): Described => match(error, DESCRIPTIONS);
