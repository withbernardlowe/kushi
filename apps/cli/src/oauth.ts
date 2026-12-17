// Signing in to a Kushi server from the terminal: OAuth 2.1 with PKCE and a
// loopback redirect (RFC 8252). The CLI listens on 127.0.0.1, opens the
// server's authorize page in the browser, where the user signs in with a
// passkey, and gets the code back on its own port. The CLI's client ID is
// the server's metadata document for it, so nothing is registered first.
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { type AsyncResult, err, fromPromise, ok } from "@kushi/core/lib/result/index.ts";
import type { Fetch } from "@kushi/core/sync/http-server-vault.ts";
import { type Authenticator, AuthFailed, type Tokens } from "./server.ts";

/** Where the CLI's client metadata document is on every Kushi server. */
export const CLI_CLIENT_PATH = "/oauth/clients/cli.json";

export type OAuthDeps = {
  readonly fetch: Fetch;
  /** Opens `url` in the user's browser. */
  readonly openBrowser: (url: string) => Promise<void>;
  /** Tells the user something, such as the URL in case the browser did not open. */
  readonly say: (text: string) => void;
  readonly now: () => Date;
  /** How long to wait for the browser to come back. */
  readonly timeoutMs?: number;
};

type Endpoints = {
  readonly authorize: string;
  readonly token: string;
  readonly revocation: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const base64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");

/** A PKCE verifier and its S256 challenge. */
const pkce = () => {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
};

const unreachable = (origin: string) => (cause: unknown) =>
  new AuthFailed(`連不到 ${origin}（${String(cause)}）`);

/** The server's OAuth endpoints, from its authorization server metadata. */
const discover = async (deps: OAuthDeps, origin: string): AsyncResult<Endpoints, AuthFailed> => {
  const response = await fromPromise(
    deps.fetch(`${origin}/.well-known/oauth-authorization-server`, { method: "GET", headers: {} }),
    unreachable(origin),
  );
  if (response._tag === "Err") return response;
  if (response.value.status !== 200) {
    return err(new AuthFailed(`${origin} 不像是 Kushi 伺服器（HTTP ${response.value.status}）`));
  }
  const json = await fromPromise(response.value.json(), unreachable(origin));
  if (json._tag === "Err") return json;
  const metadata = json.value;
  if (!isRecord(metadata)) return err(new AuthFailed(`${origin} 的 OAuth 設定讀不懂`));
  const authorize = metadata["authorization_endpoint"];
  const token = metadata["token_endpoint"];
  const revocation = metadata["revocation_endpoint"] ?? token;
  if (
    typeof authorize !== "string" ||
    typeof token !== "string" ||
    typeof revocation !== "string"
  ) {
    return err(new AuthFailed(`${origin} 的 OAuth 設定讀不懂`));
  }
  return ok({ authorize, token, revocation });
};

/** Posts a form to the token endpoint and reads the tokens it gives. */
const requestTokens = async (
  deps: OAuthDeps,
  origin: string,
  url: string,
  form: Record<string, string>,
): AsyncResult<Tokens, AuthFailed> => {
  const response = await fromPromise(
    deps.fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    }),
    unreachable(origin),
  );
  if (response._tag === "Err") return response;
  const json = await fromPromise(response.value.json(), unreachable(origin));
  if (json._tag === "Err") return json;
  const body = json.value;
  if (
    response.value.status !== 200 ||
    !isRecord(body) ||
    typeof body["access_token"] !== "string"
  ) {
    const reason = isRecord(body) && typeof body["error"] === "string" ? body["error"] : "";
    return err(new AuthFailed(`換不到 token（HTTP ${response.value.status} ${reason}）`));
  }
  const refreshToken = body["refresh_token"];
  const expiresIn = body["expires_in"];
  return ok({
    accessToken: body["access_token"],
    ...(typeof refreshToken === "string" ? { refreshToken } : {}),
    ...(typeof expiresIn === "number"
      ? { expiresAt: deps.now().getTime() + expiresIn * 1000 }
      : {}),
  });
};

type Callback = { readonly code: string; readonly state: string };

/**
 * Listens on a free port of 127.0.0.1 for the browser to come back to
 * `/callback`; gives the redirect URI and the code it brings.
 */
const loopback = async (
  timeoutMs: number,
): AsyncResult<
  { redirectUri: string; callback: AsyncResult<Callback, AuthFailed> },
  AuthFailed
> => {
  let settle: (result: Awaited<AsyncResult<Callback, AuthFailed>>) => void = () => {};
  const callback = new Promise<Awaited<AsyncResult<Callback, AuthFailed>>>((resolve) => {
    settle = resolve;
  });
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/callback") {
      response.writeHead(404).end();
      return;
    }
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    const done = code !== null && state !== null;
    response
      .writeHead(done ? 200 : 400, { "Content-Type": "text/html; charset=utf-8" })
      .end(
        done
          ? "<!doctype html><title>Kushi</title><p>登入完成，可以關掉這個分頁，回到終端機。</p>"
          : "<!doctype html><title>Kushi</title><p>登入沒有完成。</p>",
      );
    settle(
      done
        ? ok({ code, state })
        : err(new AuthFailed(url.searchParams.get("error") ?? "瀏覽器沒有帶回授權碼")),
    );
  });
  const listening = await fromPromise(
    new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        resolve(typeof address === "object" && address !== null ? address.port : 0);
      });
    }),
    (cause) => new AuthFailed(`開不了本機的連接埠（${String(cause)}）`),
  );
  if (listening._tag === "Err") return listening;
  const timer = setTimeout(() => settle(err(new AuthFailed("等太久，登入沒有完成"))), timeoutMs);
  const finished = callback.finally(() => {
    clearTimeout(timer);
    server.close();
  });
  return ok({ redirectUri: `http://127.0.0.1:${listening.value}/callback`, callback: finished });
};

/** Signs in to Kushi servers through the browser. */
export const createOAuthAuthenticator = (deps: OAuthDeps): Authenticator => ({
  login: async (origin) => {
    const endpoints = await discover(deps, origin);
    if (endpoints._tag === "Err") return endpoints;
    const listening = await loopback(deps.timeoutMs ?? 5 * 60_000);
    if (listening._tag === "Err") return listening;
    const { redirectUri, callback } = listening.value;
    const clientId = `${origin}${CLI_CLIENT_PATH}`;
    const { verifier, challenge } = pkce();
    const state = base64url(randomBytes(16));
    const url = new URL(endpoints.value.authorize);
    for (const [key, value] of Object.entries({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "read write",
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: origin,
    })) {
      url.searchParams.set(key, value);
    }
    deps.say(`請在瀏覽器裡登入 ${origin}。瀏覽器沒有自己打開的話，打開這個網址：\n${url.href}`);
    await fromPromise(deps.openBrowser(url.href), () => undefined);
    const came = await callback;
    if (came._tag === "Err") return came;
    if (came.value.state !== state) return err(new AuthFailed("瀏覽器帶回的 state 不對"));
    return requestTokens(deps, origin, endpoints.value.token, {
      grant_type: "authorization_code",
      code: came.value.code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier,
      resource: origin,
    });
  },
  refresh: async (origin, tokens) => {
    if (tokens.refreshToken === undefined) return err(new AuthFailed("沒有 refresh token"));
    const endpoints = await discover(deps, origin);
    if (endpoints._tag === "Err") return endpoints;
    return requestTokens(deps, origin, endpoints.value.token, {
      grant_type: "refresh_token",
      refresh_token: tokens.refreshToken,
      client_id: `${origin}${CLI_CLIENT_PATH}`,
      resource: origin,
    });
  },
  revoke: async (origin, tokens) => {
    const endpoints = await discover(deps, origin);
    if (endpoints._tag === "Err") return endpoints;
    // Revoking the refresh token revokes the whole grant (RFC 7009).
    const response = await fromPromise(
      deps.fetch(endpoints.value.revocation, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          token: tokens.refreshToken ?? tokens.accessToken,
          client_id: `${origin}${CLI_CLIENT_PATH}`,
        }).toString(),
      }),
      unreachable(origin),
    );
    if (response._tag === "Err") return response;
    return response.value.status === 200
      ? ok(undefined)
      : err(new AuthFailed(`撤銷失敗（HTTP ${response.value.status}）`));
  },
});
