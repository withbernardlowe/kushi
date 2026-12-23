// OAuth over the Worker's HTTP routes: the authorization code flow with
// PKCE for the app (a client ID metadata document) and for a program on the
// owner's computer (a loopback redirect), the consent page, and the API's checks of the grant's vaults
// and scope.
import { exports as worker } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import {
  APP,
  api,
  approve,
  authorize,
  authorizeUrl,
  type Browser,
  browser,
  codeOf,
  createVault,
  exchange,
  handleOf,
  ORIGIN,
  pkce,
  routeFetchToWorker,
  signedInOwner,
} from "./testing.ts";
import { registerMcpClient } from "../mcp/testing.ts";

let owner: Browser;

beforeAll(async () => {
  owner = await signedInOwner();
});

beforeEach(() => {
  routeFetchToWorker();
});

describe("signing in a client", () => {
  test("the app signs in with PKCE as its client ID metadata document, and gets a token for the API", async () => {
    const { verifier, challenge } = await pkce();

    const redirect = await approve(owner, authorizeUrl(APP, { challenge, state: "s-42" }), {
      access: "write",
      vaults: "all",
    });

    expect(redirect.status).toBe(302);
    const location = new URL(redirect.headers.get("Location") ?? "");
    expect(`${location.origin}${location.pathname}`).toBe(APP.redirectUri);
    expect(location.searchParams.get("state")).toBe("s-42");
    const tokens = await exchange(APP, codeOf(redirect), verifier);
    expect(tokens.status).toBe(200);
    const { access_token, scope } = await tokens.json<{ access_token: string; scope: string }>();
    expect(scope.split(" ").toSorted()).toEqual(["read", "write"]);
    expect((await api(access_token, "GET", "/api/vaults")).status).toBe(200);
  });

  test("a program on this computer gets its code back on the port it listens on, and the page warns that it goes to this computer", async () => {
    const { verifier, challenge } = await pkce();
    const agent = await registerMcpClient();
    const url = authorizeUrl(agent, { challenge });

    const page = await (await owner.get(url)).text();
    expect(page).toContain("127.0.0.1");
    expect(page).toContain("你電腦上的程式");
    const redirect = await approve(owner, url, { access: "read", vaults: "all" });

    expect(redirect.headers.get("Location")).toMatch(/^http:\/\/127\.0\.0\.1:33418\/callback\?/);
    expect((await exchange(agent, codeOf(redirect), verifier)).status).toBe(200);
  });

  test("the consent page names the client, the domain that vouches for it, and where the access goes", async () => {
    const { challenge } = await pkce();

    const page = await owner.get(authorizeUrl(APP, { challenge }));

    const html = await page.text();
    expect(html).toContain("Kushi");
    expect(html).toContain("由 <strong>kushi.test</strong> 提供");
    expect(html).not.toContain("你電腦上的程式");
    expect(page.headers.get("X-Frame-Options")).toBe("DENY");
  });

  test("a client that signed in only for reading is offered read-only first", async () => {
    const { challenge } = await pkce();

    const html = await (await owner.get(authorizeUrl(APP, { challenge, scope: "read" }))).text();

    expect(html).toMatch(/value="read" checked/);
    expect(html).not.toMatch(/value="write" checked/);
  });

  test("without signing in, /authorize sends the browser to sign in and come back", async () => {
    const { challenge } = await pkce();
    const url = authorizeUrl(APP, { challenge });

    const response = await browser().get(url);

    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("Location") ?? "");
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("next")).toBe(url);
  });

  test("declining sends access_denied back to the client", async () => {
    const { challenge } = await pkce();
    const shown = await owner.get(authorizeUrl(APP, { challenge }));

    const denied = await owner.postForm("/authorize", [
      ["handle", handleOf(await shown.text())],
      ["decision", "deny"],
    ]);

    expect(denied.status).toBe(302);
    const location = new URL(denied.headers.get("Location") ?? "");
    expect(location.searchParams.get("error")).toBe("access_denied");
  });

  test("an answer that is not a form is a bad request", async () => {
    const answered = await owner.send("/authorize", {
      method: "POST",
      headers: { "Content-Type": "multipart/form-data" },
      body: "not a form",
    });

    expect(answered.status).toBe(400);
  });

  test("a consent form works once", async () => {
    const { challenge } = await pkce();
    const handle = handleOf(await (await owner.get(authorizeUrl(APP, { challenge }))).text());
    const answer = [
      ["handle", handle],
      ["decision", "approve"],
      ["access", "read"],
      ["vaults", "all"],
    ] as const;
    expect((await owner.postForm("/authorize", answer)).status).toBe(302);

    expect((await owner.postForm("/authorize", answer)).status).toBe(400);
  });
});

describe("PKCE", () => {
  test("a client without a code challenge is turned back", async () => {
    const response = await owner.get(authorizeUrl(APP));

    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("Location") ?? "");
    expect(location.searchParams.get("error")).toBe("invalid_request");
  });

  test("only S256 is accepted, not plain", async () => {
    const { verifier } = await pkce();

    const response = await owner.get(authorizeUrl(APP, { challenge: verifier, method: "plain" }));

    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("Location") ?? "");
    expect(location.searchParams.get("error")).toBe("invalid_request");
  });

  test("the code is exchanged only with the verifier its challenge came from", async () => {
    const { challenge } = await pkce();
    const other = await pkce();
    const redirect = await approve(owner, authorizeUrl(APP, { challenge }), {
      access: "read",
      vaults: "all",
    });

    const tokens = await exchange(APP, codeOf(redirect), other.verifier);

    expect(tokens.status).toBe(400);
    expect(await tokens.json()).toEqual(expect.objectContaining({ error: "invalid_grant" }));
  });
});

describe("the API", () => {
  test("without a token it answers 401 with a challenge naming this server's resource metadata", async () => {
    const response = await worker.default.fetch(`${ORIGIN}/api/vaults`, {
      headers: { "Kushi-Api-Version": "1" },
    });

    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain(
      `${ORIGIN}/.well-known/oauth-protected-resource`,
    );
  });

  test("answers any origin: the official app reaches anyone's server", async () => {
    const { access_token } = await authorize(owner, { access: "read", vaults: "all" });

    const response = await worker.default.fetch(`${ORIGIN}/api/vaults`, {
      headers: {
        Authorization: `Bearer ${access_token}`,
        "Kushi-Api-Version": "1",
        Origin: "https://somewhere.else",
      },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("https://somewhere.else");
  });

  test("a token lists only the vaults it was given", async () => {
    const { access_token: all } = await authorize(owner, { access: "write", vaults: "all" });
    const diary = await createVault(all, "日記");
    await createVault(all, "工作");

    const { access_token: one } = await authorize(owner, { access: "write", vaults: [diary] });

    const listed = await (await api(one, "GET", "/api/vaults")).json<{ vaults: unknown[] }>();
    expect(listed.vaults).toEqual([{ id: diary, name: "日記" }]);
  });

  test("a vault the token was not given is forbidden", async () => {
    const { access_token: all } = await authorize(owner, { access: "write", vaults: "all" });
    const given = await createVault(all, "給了的");
    const other = await createVault(all, "沒給的");
    const { access_token: one } = await authorize(owner, { access: "write", vaults: [given] });

    expect((await api(one, "GET", `/api/vaults/${given}/list`)).status).toBe(200);
    const refused = await api(one, "GET", `/api/vaults/${other}/list`);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: "forbidden" });
  });

  test("a read-only token reads, but every write is refused with a challenge for the write scope", async () => {
    const { access_token: all } = await authorize(owner, { access: "write", vaults: "all" });
    const vault = await createVault(all, "唯讀的");
    const { access_token: read } = await authorize(owner, { access: "read", vaults: [vault] });

    expect((await api(read, "GET", `/api/vaults/${vault}/list`)).status).toBe(200);
    const write = await api(read, "PUT", `/api/vaults/${vault}/folders?path=a`);
    expect(write.status).toBe(403);
    expect(write.headers.get("WWW-Authenticate")).toContain("insufficient_scope");
  });

  test("creating a vault needs write access to every vault, as the new one is among them", async () => {
    const { access_token: all } = await authorize(owner, { access: "write", vaults: "all" });
    const vault = await createVault(all, "有的");
    const { access_token: readAll } = await authorize(owner, { access: "read", vaults: "all" });
    const { access_token: writeOne } = await authorize(owner, {
      access: "write",
      vaults: [vault],
    });

    expect((await api(readAll, "POST", "/api/vaults", { name: "新的" })).status).toBe(403);
    expect((await api(writeOne, "POST", "/api/vaults", { name: "新的" })).status).toBe(403);
    expect((await api(all, "POST", "/api/vaults", { name: "新的" })).status).toBe(201);
  });

  test("a vault's name is unique within the account", async () => {
    const { access_token } = await authorize(owner, { access: "write", vaults: "all" });
    await createVault(access_token, "同名");

    const again = await api(access_token, "POST", "/api/vaults", { name: "同名" });

    expect(again.status).toBe(409);
  });
});
