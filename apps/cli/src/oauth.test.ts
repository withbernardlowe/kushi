import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import type { Fetch, HttpInit } from "@kushi/core/sync/http-server-vault.ts";
import { err } from "@kushi/core/lib/result/index.ts";
import { createOAuthAuthenticator } from "./oauth.ts";
import { AuthorizationDenied, RevocationFailed, TokenRequestFailed } from "./server.ts";

const ORIGIN = "https://kushi.example.com";
const NOW = new Date(2026, 11, 10, 9, 5);

const json = (status: number, body: unknown) => ({
  status,
  headers: { get: () => null },
  arrayBuffer: async () => new ArrayBuffer(0),
  json: async () => body,
});

/**
 * A server's OAuth endpoints as the CLI sees them: it hands out a code for
 * the challenge it was given and exchanges it only for the matching verifier.
 */
const fakeServer = () => {
  const forms: Record<string, string>[] = [];
  let challenge = "";
  const fetch: Fetch = async (url: string, init: HttpInit) => {
    if (url === `${ORIGIN}/.well-known/oauth-authorization-server`) {
      return json(200, {
        authorization_endpoint: `${ORIGIN}/authorize`,
        token_endpoint: `${ORIGIN}/oauth/token`,
        revocation_endpoint: `${ORIGIN}/oauth/token`,
      });
    }
    const form = Object.fromEntries(new URLSearchParams(String(init.body ?? "")));
    forms.push(form);
    if (form["grant_type"] === "authorization_code") {
      const digest = createHash("sha256")
        .update(form["code_verifier"] ?? "")
        .digest("base64url");
      if (form["code"] !== "the-code" || digest !== challenge) {
        return json(400, { error: "invalid_grant" });
      }
      return json(200, { access_token: "access", refresh_token: "refresh", expires_in: 3600 });
    }
    if (form["token"] === "refresh") return json(200, {});
    return json(400, { error: "invalid_request" });
  };
  /** The browser: the user approves, the server redirects back to the CLI's loopback port. */
  const openBrowser = async (href: string) => {
    const url = new URL(href);
    challenge = url.searchParams.get("code_challenge") ?? "";
    const back = new URL(url.searchParams.get("redirect_uri") ?? "");
    back.searchParams.set("code", "the-code");
    back.searchParams.set("state", url.searchParams.get("state") ?? "");
    await globalThis.fetch(back);
  };
  return { fetch, openBrowser, forms, opened: () => challenge };
};

test("login signs in through the browser with PKCE and a loopback redirect", async () => {
  const server = fakeServer();
  let authorizeUrl = "";
  const auth = createOAuthAuthenticator({
    fetch: server.fetch,
    openBrowser: async (href) => {
      authorizeUrl = href;
      await server.openBrowser(href);
    },
    say: () => {},
    now: () => NOW,
  });

  const tokens = await auth.login(ORIGIN);

  expect(tokens).toEqual({
    _tag: "Ok",
    value: { accessToken: "access", refreshToken: "refresh", expiresAt: NOW.getTime() + 3600_000 },
  });
  const params = new URL(authorizeUrl).searchParams;
  expect(params.get("client_id")).toBe(`${ORIGIN}/oauth/clients/cli.json`);
  expect(params.get("code_challenge_method")).toBe("S256");
  expect(params.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
});

test("logout revokes the refresh token, which takes the whole grant with it", async () => {
  const server = fakeServer();
  const auth = createOAuthAuthenticator({ ...server, say: () => {}, now: () => NOW });

  const revoked = await auth.revoke(ORIGIN, { accessToken: "access", refreshToken: "refresh" });

  expect(revoked._tag).toBe("Ok");
  expect(server.forms.at(-1)).toEqual({
    token: "refresh",
    client_id: `${ORIGIN}/oauth/clients/cli.json`,
  });
});

const quiet = { say: () => {}, now: () => NOW };

test("login cannot reach the server: ServerUnreachable, as when syncing", async () => {
  const auth = createOAuthAuthenticator({
    fetch: async () => Promise.reject(new TypeError("fetch failed")),
    openBrowser: async () => {},
    ...quiet,
  });

  const result = await auth.login(ORIGIN);

  expect(result._tag === "Err" && result.error._tag).toBe("ServerUnreachable");
});

test("login at a URL with no OAuth metadata: NotKushiServer", async () => {
  const auth = createOAuthAuthenticator({
    fetch: async () => json(404, {}),
    openBrowser: async () => {},
    ...quiet,
  });

  const result = await auth.login(ORIGIN);

  expect(result._tag === "Err" && result.error._tag).toBe("NotKushiServer");
});

test("login where the OAuth metadata makes no sense: NotKushiServer", async () => {
  const auth = createOAuthAuthenticator({
    fetch: async () => json(200, { issuer: ORIGIN }),
    openBrowser: async () => {},
    ...quiet,
  });

  const result = await auth.login(ORIGIN);

  expect(result._tag === "Err" && result.error._tag).toBe("NotKushiServer");
});

test("login where the user never finishes in the browser: LoginTimedOut", async () => {
  const server = fakeServer();
  const auth = createOAuthAuthenticator({
    fetch: server.fetch,
    openBrowser: async () => {},
    timeoutMs: 10,
    ...quiet,
  });

  const result = await auth.login(ORIGIN);

  expect(result._tag === "Err" && result.error._tag).toBe("LoginTimedOut");
});

test("login the user denies on the authorize page: AuthorizationDenied", async () => {
  const server = fakeServer();
  const auth = createOAuthAuthenticator({
    fetch: server.fetch,
    openBrowser: async (href) => {
      const url = new URL(href);
      const back = new URL(url.searchParams.get("redirect_uri") ?? "");
      back.searchParams.set("error", "access_denied");
      back.searchParams.set("state", url.searchParams.get("state") ?? "");
      await globalThis.fetch(back);
    },
    ...quiet,
  });

  const result = await auth.login(ORIGIN);

  expect(result).toEqual(err(new AuthorizationDenied("access_denied")));
});

test("login whose code the server will not exchange: TokenRequestFailed", async () => {
  const server = fakeServer();
  const auth = createOAuthAuthenticator({
    fetch: server.fetch,
    openBrowser: async (href) => {
      const url = new URL(href);
      const back = new URL(url.searchParams.get("redirect_uri") ?? "");
      back.searchParams.set("code", "a-stale-code");
      back.searchParams.set("state", url.searchParams.get("state") ?? "");
      await globalThis.fetch(back);
    },
    ...quiet,
  });

  const result = await auth.login(ORIGIN);

  expect(result).toEqual(err(new TokenRequestFailed(400, "invalid_grant")));
});

test("refresh the server turns down: TokenRequestFailed", async () => {
  const server = fakeServer();
  const auth = createOAuthAuthenticator({ ...server, ...quiet });

  const result = await auth.refresh(ORIGIN, { accessToken: "access", refreshToken: "revoked" });

  expect(result._tag === "Err" && result.error._tag).toBe("TokenRequestFailed");
});

test("logout the server will not confirm: RevocationFailed", async () => {
  const server = fakeServer();
  const auth = createOAuthAuthenticator({ ...server, ...quiet });

  const result = await auth.revoke(ORIGIN, { accessToken: "access", refreshToken: "stranger" });

  expect(result).toEqual(err(new RevocationFailed(400)));
});

test("login where the browser brings back another state: StateMismatch", async () => {
  const server = fakeServer();
  const auth = createOAuthAuthenticator({
    fetch: server.fetch,
    openBrowser: async (href) => {
      const url = new URL(href);
      const back = new URL(url.searchParams.get("redirect_uri") ?? "");
      back.searchParams.set("code", "the-code");
      back.searchParams.set("state", "forged");
      await globalThis.fetch(back);
    },
    ...quiet,
  });

  const result = await auth.login(ORIGIN);

  expect(result._tag === "Err" && result.error._tag).toBe("StateMismatch");
});

test("refresh without a refresh token: NoRefreshToken", async () => {
  const server = fakeServer();
  const auth = createOAuthAuthenticator({ ...server, ...quiet });

  const result = await auth.refresh(ORIGIN, { accessToken: "access" });

  expect(result._tag === "Err" && result.error._tag).toBe("NoRefreshToken");
});

test("a token endpoint that answers with something other than JSON: TokenRequestFailed, not unreachable", async () => {
  const server = fakeServer();
  const auth = createOAuthAuthenticator({
    ...quiet,
    openBrowser: server.openBrowser,
    fetch: async (url, init) =>
      url === `${ORIGIN}/oauth/token`
        ? {
            ...json(502, {}),
            json: async () => Promise.reject(new SyntaxError("Unexpected token <")),
          }
        : server.fetch(url, init),
  });

  const result = await auth.refresh(ORIGIN, { accessToken: "access", refreshToken: "refresh" });

  expect(result).toEqual(err(new TokenRequestFailed(502, undefined)));
});
