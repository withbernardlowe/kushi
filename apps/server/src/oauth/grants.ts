// The grants a user has given (one per client and device), beyond what the
// OAuth provider keeps: when each was last used, and refresh token reuse
// detection. The provider rotates refresh tokens and lets the previous one
// work until the new one is used (a client that lost an answer retries), but
// it does not notice an old token used again later: that is a copy in other
// hands, and the whole grant ends (spec #146, user story 19).
import type { GrantSummary, OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { Env } from "../env.ts";
import { type AsyncResult, err, fromPromise, ok } from "@kushi/core/lib/result/index.ts";
import { isRecord } from "@kushi/core/lib/record/index.ts";
import { accounts } from "../auth/session.ts";
import { OAUTH_ROUTES } from "./provider.ts";
import { sha256Hex } from "../sha256.ts";

/**
 * The grant a token belongs to. The provider writes every token as
 * `userId:grantId:secret`, and account IDs have no ':'.
 */
export const grantOf = (token: string): { id: string; accountId: string } | undefined => {
  const [accountId, id, secret, ...rest] = token.split(":");
  if (accountId === undefined || id === undefined || secret === undefined) return undefined;
  return rest.length === 0 ? { id, accountId } : undefined;
};

/**
 * Ends a grant: the provider revokes its tokens, the account forgets it, and
 * its live connections close, as a socket already open never shows a token
 * again.
 */
const endGrant = async (
  env: Env,
  oauth: OAuthHelpers,
  grant: { readonly id: string; readonly accountId: string },
): Promise<void> => {
  await oauth.revokeGrant(grant.id, grant.accountId);
  const store = accounts(env);
  await store.forgetGrant(grant.id);
  const vaults = await store.vaults(grant.accountId);
  await Promise.all(
    vaults.map((vault) => env.VAULT.get(env.VAULT.idFromName(vault.id)).endGrant(grant.id)),
  );
};

/** The paths that take a bearer token: the API, and MCP. */
const isResource = (path: string): boolean =>
  path.startsWith(OAUTH_ROUTES.api) || path === "/mcp" || path.startsWith("/mcp/");

const bearer = (request: Request): string | undefined => {
  const header = request.headers.get("Authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice("Bearer ".length) : undefined;
};

/** The token request's form; undefined when it is not one, and the provider says why. */
const formOf = async (request: Request): Promise<FormData | undefined> => {
  const type = request.headers.get("Content-Type") ?? "";
  if (!type.startsWith("application/x-www-form-urlencoded")) return undefined;
  const form = await fromPromise(
    () => request.clone().formData(),
    () => undefined,
  );
  return form._tag === "Ok" ? form.value : undefined;
};

/** The refresh token the provider's answer issued, if it issued one. */
const issuedRefreshToken = async (response: Response): Promise<string | undefined> => {
  const body = await fromPromise(
    () => response.clone().json<unknown>(),
    () => undefined,
  );
  if (body._tag === "Err" || !isRecord(body.value)) return undefined;
  const token = body.value["refresh_token"];
  return typeof token === "string" ? token : undefined;
};

/** What the Worker hands requests to: the OAuth provider. */
export type Provider = {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response>;
};

/** The token endpoint, with refresh token reuse detection in front. */
const tokenEndpoint = async (
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  provider: Provider,
  oauth: () => OAuthHelpers,
): Promise<Response> => {
  const form = await formOf(request);
  const grantType = form?.get("grant_type");
  const presented = grantType === "refresh_token" ? form?.get("refresh_token") : undefined;
  const presentedHash = typeof presented === "string" ? await sha256Hex(presented) : null;
  const store = accounts(env);

  if (presentedHash !== null) {
    const stolen = await store.retiredRefreshToken(presentedHash);
    if (stolen !== undefined) {
      await endGrant(env, oauth(), stolen);
      // The provider now answers invalid_grant itself, with its CORS headers.
      return provider.fetch(request, env, ctx);
    }
  }

  const response = await provider.fetch(request, env, ctx);
  if (!response.ok || (grantType !== "refresh_token" && grantType !== "authorization_code")) {
    return response;
  }
  const issued = await issuedRefreshToken(response);
  const grant = issued === undefined ? undefined : grantOf(issued);
  if (issued !== undefined && grant !== undefined) {
    await store.refreshTokenIssued(grant, presentedHash, await sha256Hex(issued));
  }
  return response;
};

/**
 * Hands the request to the OAuth provider, watching the grants: the token
 * endpoint gets reuse detection, and a request the API or MCP accepted
 * counts as a use of its grant.
 */
export const trackGrants = async (
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  provider: Provider,
  oauth: () => OAuthHelpers,
): Promise<Response> => {
  const url = new URL(request.url);
  if (url.pathname === OAUTH_ROUTES.token && request.method === "POST") {
    return tokenEndpoint(request, env, ctx, provider, oauth);
  }
  const response = await provider.fetch(request, env, ctx);
  const token = isResource(url.pathname) ? bearer(request) : undefined;
  const grant = token === undefined ? undefined : grantOf(token);
  if (grant !== undefined && response.status !== 401) {
    ctx.waitUntil(accounts(env).grantUsed(grant.id));
  }
  return response;
};

/** What the account page shows about a grant. */
export type GrantView = {
  readonly id: string;
  /** The client's name, as its metadata said when the user approved it. */
  readonly clientName: string;
  /** Where the user approved it: the browser and system, roughly. */
  readonly device: string | undefined;
  readonly scope: readonly string[];
  readonly createdAt: number;
  /** When its client last used it, if since this server started keeping track. */
  readonly lastUsedAt: number | undefined;
};

/** What the consent page stores with a grant, for the account page. */
export type GrantMetadata = { readonly clientName: string; readonly device?: string };

const text = (record: unknown, key: string): string | undefined => {
  if (typeof record !== "object" || record === null || !(key in record)) return undefined;
  const value: unknown = Reflect.get(record, key);
  return typeof value === "string" ? value : undefined;
};

const clientNameOf = (grant: GrantSummary): string =>
  text(grant.metadata, "clientName") ?? grant.clientId;

/** The account's grants, most recently used first. */
export const accountGrants = async (
  env: Env,
  oauth: OAuthHelpers,
  accountId: string,
): Promise<GrantView[]> => {
  const grants: GrantSummary[] = [];
  let cursor: string | undefined;
  do {
    const page = await oauth.listUserGrants(accountId, cursor === undefined ? {} : { cursor });
    grants.push(...page.items);
    cursor = page.cursor;
  } while (cursor !== undefined);
  const lastUsed = await accounts(env).grantsLastUsed(accountId);
  return grants
    .map((grant): GrantView => ({
      id: grant.id,
      clientName: clientNameOf(grant),
      device: text(grant.metadata, "device"),
      scope: grant.scope,
      createdAt: grant.createdAt * 1000,
      lastUsedAt: lastUsed[grant.id],
    }))
    .toSorted((a, b) => (b.lastUsedAt ?? b.createdAt) - (a.lastUsedAt ?? a.createdAt));
};

/**
 * A grant as a device (裝置) is named wherever a change is told apart by
 * who made it (the activity log): the client and where it was approved,
 * such as "Kushi · macOS 上的 Chrome".
 */
export const deviceName = (grant: GrantView): string =>
  grant.device === undefined ? grant.clientName : `${grant.clientName} · ${grant.device}`;

/** The account has no grant with this ID. */
export class GrantNotFound {
  readonly _tag = "GrantNotFound";
  constructor(readonly grantId: string) {}
}

/** Revokes one of the account's grants: its tokens stop working at once. */
export const revokeGrant = async (
  env: Env,
  oauth: OAuthHelpers,
  accountId: string,
  grantId: string,
): AsyncResult<void, GrantNotFound> => {
  const grants = await accountGrants(env, oauth, accountId);
  if (!grants.some((grant) => grant.id === grantId)) return err(new GrantNotFound(grantId));
  await endGrant(env, oauth, { id: grantId, accountId });
  return ok(undefined);
};

const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/iPhone|iPad/, "iOS"],
  [/Android/, "Android"],
  [/CrOS/, "ChromeOS"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/Windows/, "Windows"],
  [/Linux/, "Linux"],
];
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/Edg\//, "Edge"],
  [/Firefox\//, "Firefox"],
  [/Chrome\//, "Chrome"],
  [/Safari\//, "Safari"],
];

/** A short description of the browser that sent `userAgent`, such as "macOS 上的 Chrome". */
export const deviceOf = (userAgent: string | null): string | undefined => {
  if (userAgent === null) return undefined;
  const system = SYSTEMS.find(([pattern]) => pattern.test(userAgent))?.[1];
  const browser = BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1];
  if (system === undefined && browser === undefined) return undefined;
  if (system === undefined) return browser;
  return browser === undefined ? system : `${system} 上的 ${browser}`;
};
