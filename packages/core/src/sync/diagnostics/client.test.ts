import { expect, test } from "vitest";
import { panic } from "../../lib/result/index.ts";
import type { Fetch, HttpInit } from "../http-server-vault.ts";
import { createDiagnosticsClient } from "./client.ts";
import { parseSentEvent } from "./event.ts";
import { parsePathKey } from "./path-token.ts";

const SERVER = "https://kushi.test";
const KEY = parsePathKey("ab".repeat(32));

/** A client of a server that answers with `status` and `body`, and what it was asked. */
const clientOf = (status: number, body: unknown = {}, token: string | undefined = "a-token") => {
  const asked: (HttpInit & { readonly url: string })[] = [];
  const fetch: Fetch = async (url, init) => {
    asked.push({ url, ...init });
    return {
      status,
      headers: { get: () => null },
      arrayBuffer: async () => new ArrayBuffer(0),
      json: async () => body,
    };
  };
  const client = createDiagnosticsClient({
    fetch,
    accessToken: async () => token,
    now: () => 1234,
  });
  return { asked, client };
};

const event =
  parseSentEvent({
    _tag: "UncaughtException",
    id: "e1",
    at: 1,
    source: "app",
    environment: "production",
    times: 1,
  }) ?? panic("an event");

test("posts a batch with the device's clock, going on when the page is gone", async () => {
  const { asked, client } = clientOf(204);
  expect(await client.post(SERVER, "v1", [event])).toBe("taken");
  expect(asked).toMatchObject([
    {
      url: `${SERVER}/api/vaults/v1/diagnostics`,
      method: "POST",
      keepalive: true,
      headers: { Authorization: "Bearer a-token", "Kushi-Api-Version": "1" },
    },
  ]);
  const { body } = asked[0] ?? panic("nothing asked");
  expect(JSON.parse(typeof body === "string" ? body : "")).toEqual({
    sentAt: 1234,
    events: [event],
  });
});

test.each([
  [404, { error: "no_such_route" }, "unsupported"],
  [413, { error: "too_large" }, "refused"],
  [400, { error: "bad_request" }, "refused"],
  [400, { error: "incompatible_api_version", server: 2 }, "unsupported"],
  [401, { error: "invalid_token" }, "failed"],
  [403, { error: "forbidden" }, "forbidden"],
  [429, {}, "failed"],
  [500, {}, "failed"],
])("a batch answered %i %o is %s", async (status, body, outcome) => {
  expect(await clientOf(status, body).client.post(SERVER, "v1", [event])).toBe(outcome);
});

test("asks for a vault's key", async () => {
  const { asked, client } = clientOf(200, { key: KEY });
  expect(await client.pathKey(SERVER, "v1")).toBe(KEY);
  expect(asked[0]?.url).toBe(`${SERVER}/api/vaults/v1/path-key`);
  expect(await clientOf(200, { key: "旅行" }).client.pathKey(SERVER, "v1")).toBeUndefined();
  expect(await clientOf(404).client.pathKey(SERVER, "v1")).toBe("unsupported");
  expect(await clientOf(403).client.pathKey(SERVER, "v1")).toBe("forbidden");
  expect(await clientOf(500).client.pathKey(SERVER, "v1")).toBeUndefined();
});

test("sends nothing without a token for that server, and survives no network", async () => {
  const signedOut = createDiagnosticsClient({
    fetch: () => panic("nothing to send"),
    accessToken: async () => undefined,
    now: () => 0,
  });
  expect(await signedOut.post(SERVER, "v1", [event])).toBe("failed");
  expect(await signedOut.pathKey(SERVER, "v1")).toBeUndefined();

  const offline = createDiagnosticsClient({
    fetch: () => Promise.reject(new TypeError("Failed to fetch")),
    accessToken: async () => "a-token",
    now: () => 0,
  });
  expect(await offline.post(SERVER, "v1", [event])).toBe("failed");
  expect(await offline.pathKey(SERVER, "v1")).toBeUndefined();
});
