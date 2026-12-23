// The app's client ID metadata document never goes over the network:
// on a Worker Preview's custom domain, a fetch from the Worker to its own
// hostname does not come back to it. These tests leave the Worker's
// outgoing requests alone (no routeFetchToWorker), and a test has no network.
import { exports as worker } from "cloudflare:workers";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { APP, authorizeUrl, type Browser, ORIGIN, pkce, signedInOwner } from "./testing.ts";

let owner: Browser;

beforeAll(async () => {
  owner = await signedInOwner();
});

describe("the app", () => {
  test("gets the consent page without its document being fetched over the network", async () => {
    const { challenge } = await pkce();

    const page = await owner.get(authorizeUrl(APP, { challenge }));

    expect(page.status).toBe(200);
    expect(await page.text()).toContain("由 <strong>kushi.test</strong> 提供");
  });

  test("is the only client the server has a document for", async () => {
    const app = await worker.default.fetch(`${ORIGIN}/oauth/clients/app.json`);
    const cli = await worker.default.fetch(`${ORIGIN}/oauth/clients/cli.json`);

    expect([app.status, cli.status]).toEqual([200, 404]);
  });
});

describe("a client whose document cannot be read", () => {
  test("gets a page that says so, and the Worker's log says why", async () => {
    const log = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { challenge } = await pkce();
    const elsewhere = {
      clientId: "https://elsewhere.test/client.json",
      redirectUri: "https://elsewhere.test/callback",
    };

    const page = await owner.get(authorizeUrl(elsewhere, { challenge }));

    expect(page.status).toBe(400);
    expect(await page.text()).toContain("讀不到這個 app 的描述檔");
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("https://elsewhere.test/client.json"),
      expect.anything(),
    );
  });
});
