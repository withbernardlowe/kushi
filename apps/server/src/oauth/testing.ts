// OAuth for the server's tests: a browser that signs in with a software
// passkey and answers the consent page, and a client that runs the
// authorization code flow with PKCE, the way the app, the CLI or an MCP
// client would. Everything goes through the Worker's HTTP routes.
import { exports as worker, env } from "cloudflare:workers";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import { vi } from "vitest";
import { panic } from "@kushi/core/lib/result/index.ts";
import { softwarePasskey, type SoftwarePasskey } from "../auth/testing.ts";
import { APP_CLIENT_PATH, APP_REDIRECT_PATH, CLI_CLIENT_PATH } from "./clients.ts";
import type { GrantMetadata } from "./grants.ts";
import { oauthHelpers } from "./provider.ts";

export const ORIGIN = "https://kushi.test";

/** The Kushi app, as a client: its metadata document and redirect URI. */
export const APP = {
  clientId: `${ORIGIN}${APP_CLIENT_PATH}`,
  redirectUri: `${ORIGIN}${APP_REDIRECT_PATH}`,
};
/** The CLI, listening on a port of its own. */
export const CLI = {
  clientId: `${ORIGIN}${CLI_CLIENT_PATH}`,
  redirectUri: "http://127.0.0.1:53682/callback",
};
export type Client = { readonly clientId: string; readonly redirectUri: string };

/**
 * Sends requests to this server's origin to the Worker: a test has no
 * network, and clients such as the HTTP sync client call the server with the
 * global fetch. (The OAuth provider's fetches of the app's and the CLI's
 * documents never leave the Worker; see answeringOwnDocuments.)
 */
export const routeFetchToWorker = (): void => {
  const original = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(ORIGIN) ? worker.default.fetch(input, init) : original(input, init);
  });
};

/** A browser: it keeps the cookies the server sets, by name. */
export const browser = () => {
  const cookies = new Map<string, string>();
  const send = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set("Origin", ORIGIN);
    if (cookies.size > 0) {
      headers.set("Cookie", [...cookies].map(([name, value]) => `${name}=${value}`).join("; "));
    }
    const response = await worker.default.fetch(`${ORIGIN}${path}`, {
      ...init,
      headers,
      redirect: "manual",
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair = ""] = line.split(";");
      const [name = "", ...value] = pair.split("=");
      if (/max-age=0/i.test(line)) cookies.delete(name);
      else cookies.set(name, value.join("="));
    }
    return response;
  };
  return {
    send,
    get: (path: string) => send(path),
    postJson: (path: string, body: unknown = {}) =>
      send(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    postForm: (path: string, fields: readonly (readonly [string, string])[]) =>
      send(path, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(fields.map(([name, value]) => [name, value])).toString(),
      }),
  };
};
export type Browser = ReturnType<typeof browser>;

const jsonOf = async <T>(response: Response, what: string): Promise<T> => {
  if (!response.ok) panic(`${what}: HTTP ${response.status} ${await response.text()}`);
  // oxlint-disable-next-line typescript/consistent-type-assertions -- test helper; the callers' assertions check the shape
  return (await response.json()) as T;
};

/**
 * Sets up the owner with the setup code, signed in on the returned browser.
 * Once per test file: storage is per file, and the code works once.
 */
export const signedInOwner = async (passkey?: SoftwarePasskey): Promise<Browser> => {
  const owner = browser();
  const key = passkey ?? (await softwarePasskey(-7));
  const code = env.SETUP_CODE ?? "";
  const { options } = await jsonOf<{
    options: Parameters<SoftwarePasskey["create"]>[0];
  }>(await owner.postJson("/auth/register/options", { code }), "registration options");
  const verified = await owner.postJson("/auth/register/verify", {
    code,
    response: await key.create(options, ORIGIN),
  });
  if (!verified.ok) panic(`Setting up the owner failed: ${await verified.text()}`);
  return owner;
};

/** A PKCE pair: the verifier the client keeps, the S256 challenge it sends. */
export const pkce = async (): Promise<{ verifier: string; challenge: string }> => {
  const verifier = isoBase64URL.fromBuffer(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: isoBase64URL.fromBuffer(new Uint8Array(digest)) };
};

/** The /authorize URL a client sends the browser to. */
export const authorizeUrl = (
  client: Client,
  params: { challenge?: string; method?: string; scope?: string; state?: string } = {},
): string => {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    state: params.state ?? "state-1",
    scope: params.scope ?? "read write",
    resource: ORIGIN,
  });
  if (params.challenge !== undefined) {
    query.set("code_challenge", params.challenge);
    query.set("code_challenge_method", params.method ?? "S256");
  }
  return `/authorize?${query.toString()}`;
};

/** The form handle on a consent page. */
export const handleOf = (html: string): string =>
  /name="handle" value="([^"]+)"/.exec(html)?.[1] ?? panic(`No consent form in: ${html}`);

/** What the user picks on the consent page. */
export type Consent = {
  readonly access: "read" | "write";
  /** "all", or the IDs of the vaults ticked. */
  readonly vaults: "all" | readonly string[];
};

/** Opens the consent page at `url` and approves it as `consent`; returns the redirect. */
export const approve = async (user: Browser, url: string, consent: Consent): Promise<Response> => {
  const shown = await user.get(url);
  if (shown.status !== 200) panic(`No consent page: HTTP ${shown.status} ${await shown.text()}`);
  const fields: [string, string][] = [
    ["handle", handleOf(await shown.text())],
    ["decision", "approve"],
    ["access", consent.access],
    ["vaults", consent.vaults === "all" ? "all" : "chosen"],
    ...(consent.vaults === "all"
      ? []
      : consent.vaults.map((id): [string, string] => ["vault", id])),
  ];
  return user.postForm("/authorize", fields);
};

/** The authorization code in a redirect back to the client. */
export const codeOf = (redirect: Response): string => {
  const location = redirect.headers.get("Location") ?? panic("The answer did not redirect.");
  return new URL(location).searchParams.get("code") ?? panic(`No code in ${location}`);
};

/** Exchanges a code at the token endpoint, as the client would. */
export const exchange = (client: Client, code: string, verifier: string): Promise<Response> =>
  worker.default.fetch(`${ORIGIN}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: client.redirectUri,
      client_id: client.clientId,
      code_verifier: verifier,
      resource: ORIGIN,
    }).toString(),
  });

export type Tokens = { access_token: string; refresh_token: string; scope: string };

/** The ID of the grant tokens belong to: the provider writes `userId:grantId:secret`. */
export const grantIdOf = (tokens: Tokens): string =>
  tokens.refresh_token.split(":")[1] ??
  panic(`Not a token of the provider: ${tokens.refresh_token}`);

/** The whole flow: `user` grants `client` what `consent` says; returns the tokens. */
export const authorize = async (
  user: Browser,
  consent: Consent,
  client: Client = APP,
): Promise<Tokens> => {
  const { verifier, challenge } = await pkce();
  const redirect = await approve(user, authorizeUrl(client, { challenge }), consent);
  return jsonOf<Tokens>(await exchange(client, codeOf(redirect), verifier), "token exchange");
};

/**
 * A new grant for the account `accountId`, as `consent` says, made with the
 * provider's own helpers rather than a signed-in browser: for a test that
 * has moved the clock past the browser's session and the tokens' lifetime,
 * or one that names its device (`metadata`).
 */
export const grantDirectly = async (
  accountId: string,
  consent: Consent,
  client: Client = APP,
  metadata: GrantMetadata = { clientName: "test" },
): Promise<Tokens> => {
  const oauth = oauthHelpers(ORIGIN, env, async () => new Response(null, { status: 404 }));
  const { verifier, challenge } = await pkce();
  const request = await oauth.parseAuthRequest(
    new Request(`${ORIGIN}${authorizeUrl(client, { challenge })}`),
  );
  const { redirectTo } = await oauth.completeAuthorization({
    request,
    userId: accountId,
    metadata,
    scope: consent.access === "write" ? ["read", "write"] : ["read"],
    props: { vaults: consent.vaults },
  });
  const code = new URL(redirectTo).searchParams.get("code") ?? panic(`No code in ${redirectTo}`);
  return jsonOf<Tokens>(await exchange(client, code, verifier), "token exchange");
};

/** A request to the API with a bearer token, speaking this protocol version. */
export const api = (
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> =>
  worker.default.fetch(`${ORIGIN}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Kushi-Api-Version": "1",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

/** Creates a vault with a token that may; returns its ID. */
export const createVault = async (token: string, name: string): Promise<string> =>
  (await jsonOf<{ id: string }>(await api(token, "POST", "/api/vaults", { name }), "create vault"))
    .id;

/** Trades a refresh token for new tokens at the token endpoint, as the client would. */
export const refresh = (client: Client, refreshToken: string): Promise<Response> =>
  worker.default.fetch(`${ORIGIN}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: client.clientId,
      resource: ORIGIN,
    }).toString(),
  });

/** Like `refresh`, for a refresh the test expects to work: the new tokens. */
export const refreshed = async (client: Client, refreshToken: string): Promise<Tokens> =>
  jsonOf<Tokens>(await refresh(client, refreshToken), "refresh");
