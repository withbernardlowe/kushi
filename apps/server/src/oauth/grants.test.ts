// The grants a user has given, over the Worker's HTTP routes: refresh tokens
// rotate, and a refresh token used again after its successor was used (a
// stolen copy) ends the whole grant. The account page lists the clients and
// revokes them.
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import {
  APP,
  api,
  authorize,
  type Browser,
  browser,
  grantIdOf,
  refresh,
  refreshed,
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

describe("refresh tokens", () => {
  test("rotate: each refresh gives a new refresh token and a working access token", async () => {
    const first = await authorize(owner, { access: "read", vaults: "all" });

    const second = await refreshed(APP, first.refresh_token);
    const third = await refreshed(APP, second.refresh_token);

    expect(third.refresh_token).not.toBe(second.refresh_token);
    expect((await api(third.access_token, "GET", "/api/vaults")).status).toBe(200);
  });

  test("a client that lost the answer may refresh again with the same token", async () => {
    const first = await authorize(owner, { access: "read", vaults: "all" });
    await refreshed(APP, first.refresh_token);

    const retried = await refreshed(APP, first.refresh_token);
    const next = await refreshed(APP, retried.refresh_token);

    expect((await api(next.access_token, "GET", "/api/vaults")).status).toBe(200);
  });

  test("an old refresh token used again ends the whole grant, new tokens included", async () => {
    const first = await authorize(owner, { access: "read", vaults: "all" });
    const second = await refreshed(APP, first.refresh_token);
    const third = await refreshed(APP, second.refresh_token);

    const stolen = await refresh(APP, first.refresh_token);

    expect(stolen.status).toBe(400);
    expect(await stolen.json()).toEqual(expect.objectContaining({ error: "invalid_grant" }));
    expect((await api(third.access_token, "GET", "/api/vaults")).status).toBe(401);
    expect((await refresh(APP, third.refresh_token)).status).toBe(400);
  });
});

describe("the account page", () => {
  test("lists each authorized client, by name, with when it was last used", async () => {
    await authorize(owner, { access: "write", vaults: "all" }, APP);
    const agent = await registerMcpClient("Some agent");
    const granted = await authorize(owner, { access: "read", vaults: "all" }, agent);

    const html = await (await owner.get("/account")).text();

    const item = new RegExp(`<li data-grant-id="${grantIdOf(granted)}">[\\s\\S]*?</li>`).exec(
      html,
    )?.[0];
    expect(item).toContain("Some agent");
    expect(item).toContain("唯讀");
    expect(item).toMatch(/上次使用 <time datetime="[^"]+">/);
    expect(html).toMatch(/<div class="grant-name">Kushi<\/div>/);
  });

  test("revoking a client stops its tokens at once and takes it off the list", async () => {
    const agent = await registerMcpClient();
    const tokens = await authorize(owner, { access: "read", vaults: "all" }, agent);
    const id = grantIdOf(tokens);

    const revoked = await owner.send(`/auth/grants/${id}`, { method: "DELETE" });

    expect(revoked.status).toBe(200);
    expect((await api(tokens.access_token, "GET", "/api/vaults")).status).toBe(401);
    expect((await refresh(agent, tokens.refresh_token)).status).toBe(400);
    expect(await (await owner.get("/account")).text()).not.toContain(id);
  });

  test("only the signed-in account revokes, and only its own grants", async () => {
    const agent = await registerMcpClient();
    const tokens = await authorize(owner, { access: "read", vaults: "all" }, agent);
    const id = grantIdOf(tokens);

    expect((await browser().send(`/auth/grants/${id}`, { method: "DELETE" })).status).toBe(401);
    expect((await owner.send("/auth/grants/no-such-grant", { method: "DELETE" })).status).toBe(404);
    expect((await api(tokens.access_token, "GET", "/api/vaults")).status).toBe(200);
  });
});
