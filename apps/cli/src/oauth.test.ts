import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import type { Fetch, HttpInit } from "@kushi/core/sync/http-server-vault.ts";
import { createOAuthAuthenticator } from "./oauth.ts";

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
