import { exports as worker } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  BATCH_EVENTS,
  BATCH_MAX_BYTES,
  createMemoryRecorder,
  diagnosticId,
  diagnosticsPaths,
  OPERATION_HEADER,
  recordingFetch,
  REQUEST_HEADER,
} from "@kushi/core/sync/diagnostics/index.ts";
import { apiPaths, createHttpServerVault } from "@kushi/core/sync/http-server-vault.ts";
import { call, createIntegrationKey } from "../access/testing.ts";
import {
  authorize,
  type Browser,
  createVault,
  ORIGIN,
  routeFetchToWorker,
  signedInOwner,
} from "../oauth/testing.ts";
import { captureLog } from "./testing.ts";

const DAY = 24 * 60 * 60 * 1000;
const FRAME = { source: "index-B1x2.js", line: 12, column: 345 };

let owner: Browser;
let token = "";
let vault = "";

beforeAll(async () => {
  owner = await signedInOwner();
  token = (await authorize(owner, { access: "write", vaults: "all" })).access_token;
  vault = await createVault(token, "筆記");
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** An event a device sends: an exception, unless `extra` says otherwise. */
const event = (id: string, extra: Record<string, unknown> = {}) => ({
  _tag: "UncaughtException",
  id,
  at: Date.now(),
  source: "app",
  environment: "production",
  commit: "abc1234",
  device: "device-1",
  online: true,
  visible: false,
  from: "error",
  name: "TypeError",
  stack: [FRAME],
  times: 1,
  ...extra,
});

const send = (body: unknown, bearer = token) =>
  call(
    bearer,
    "POST",
    diagnosticsPaths.events(vault),
    typeof body === "string" ? body : JSON.stringify(body),
  );

describe("a batch of a device's events", () => {
  test("is logged one line each, with the vault and both clocks, and none of its own", async () => {
    const log = captureLog();
    const sentAt = Date.now() - 1_000;

    const [first, second] = [event("e1"), event("e2")];
    const response = await send({ sentAt, events: [first, second] });

    expect(response.status).toBe(204);
    const receivedAt = log.fromDevices()[0]?.receivedAt;
    expect(log.fromDevices()).toEqual([
      { ...first, vault, sentAt, receivedAt },
      { ...second, vault, sentAt, receivedAt },
    ]);
    expect(receivedAt).toBeGreaterThan(sentAt);
    // A request after it is logged, and still nothing about this one.
    await call(token, "GET", apiPaths.list(vault));
    expect(await log.settled(1)).toMatchObject([{ route: "list" }]);
    expect(log.lines).toHaveLength(3);
  });

  test("has a problem marker's code and what the person wrote, as they wrote it", async () => {
    const log = captureLog();
    const marker = { _tag: "ProblemMarker", code: "K7M-3QX", words: "剛剛「同步」很慢 / 停住" };
    await send({ sentAt: Date.now(), events: [event("e1", marker)] });
    expect(log.fromDevices()).toMatchObject([{ id: "e1", ...marker, vault }]);
  });

  test("sent again has the same event IDs", async () => {
    const log = captureLog();
    const batch = { sentAt: Date.now(), events: [event("e1")] };
    await send(batch);
    await send(batch);
    expect(log.fromDevices().map(({ id }) => id)).toEqual(["e1", "e1"]);
  });

  test("leaves out what is unknown, too old, or not a device's, and takes the rest", async () => {
    const log = captureLog();
    const now = Date.now();
    const response = await send({
      sentAt: now,
      events: [
        event("unknown", { _tag: "FromTheFuture" }),
        event("old", { at: now - 7 * DAY - 1 }),
        event("servers", { source: "server" }),
        event("request", { _tag: "ServerRequest", route: "list", durationMs: 1 }),
        "旅行/京都.md",
        event("kept", { at: now - 7 * DAY + 60_000, message: "旅行/京都.md", vault: "another" }),
      ],
    });
    expect(response.status).toBe(204);
    expect(log.fromDevices().map(({ id }) => id)).toEqual(["kept"]);
    expect(log.fromDevices()[0]).toMatchObject({ vault });
    expect(log.lines.join()).not.toMatch(/京都|another/);
  });

  test("tells how old an event is by the device's own clock, however wrong", async () => {
    const log = captureLog();
    const sentAt = Date.now() - 400 * DAY;
    await send({ sentAt, events: [event("e1", { at: sentAt - DAY }), event("e2", { at: 0 })] });
    expect(log.fromDevices().map(({ id }) => id)).toEqual(["e1"]);
  });

  test("is refused when it is too many, too large, or no batch", async () => {
    const log = captureLog();
    const sentAt = Date.now();
    const many = Array.from({ length: BATCH_EVENTS + 1 }, (_, index) => event(`e${index}`));
    expect((await send({ sentAt, events: many })).status).toBe(400);
    expect((await send({ events: [event("e1")] })).status).toBe(400);
    expect((await send({ sentAt, events: "e1" })).status).toBe(400);
    expect((await send("不是 JSON")).status).toBe(400);
    const large = await send({ sentAt, events: [event("e1", { x: "x".repeat(BATCH_MAX_BYTES) })] });
    expect(large.status).toBe(413);
    expect(await large.json()).toEqual({ error: "too_large", limit: BATCH_MAX_BYTES });
    expect(log.lines).toEqual([]);
  });

  test("the largest there may be stays well below what Workers Logs keeps of a request", async () => {
    const log = captureLog();
    const sentAt = Date.now();
    const events = Array.from({ length: BATCH_EVENTS }, (_, index) =>
      event(`e${index}`, { stack: Array.from({ length: 14 }, () => FRAME) }),
    );
    expect(JSON.stringify({ sentAt, events }).length).toBeGreaterThan(BATCH_MAX_BYTES * 0.7);
    expect((await send({ sentAt, events })).status).toBe(204);
    expect(log.fromDevices()).toHaveLength(BATCH_EVENTS);
    expect(log.lines.join("\n").length).toBeLessThan(160 * 1024);
  });
});

describe("who may send events", () => {
  test("a device that may only read the vault", async () => {
    const reader = await authorize(owner, { access: "read", vaults: [vault] });
    const log = captureLog();
    const batch = { sentAt: Date.now(), events: [event("e1")] };
    expect((await send(batch, reader.access_token)).status).toBe(204);
    expect(log.fromDevices()).toHaveLength(1);
  });

  test("no integration key, no device without the vault, and nobody signed out", async () => {
    const other = await createVault(token, "別的");
    const elsewhere = await authorize(owner, { access: "write", vaults: [other] });
    const { key } = await createIntegrationKey(owner, {
      name: "腳本",
      vaults: "all",
      abilities: ["read", "write"],
    });
    const log = captureLog();
    const batch = { sentAt: Date.now(), events: [event("e1")] };
    expect((await send(batch, key)).status).toBe(403);
    expect((await send(batch, elsewhere.access_token)).status).toBe(403);
    expect((await send(batch, "wrong")).status).toBe(401);
    expect(log.fromDevices()).toEqual([]);
  });
});

describe("the IDs of a request", () => {
  beforeEach(routeFetchToWorker);

  test("are the same in the device's event and the server's", async () => {
    const recorder = createMemoryRecorder();
    const remote = createHttpServerVault({
      server: ORIGIN,
      vault,
      accessToken: async () => token,
      fetch: recordingFetch((url, init) => fetch(url, init), {
        recorder,
        newId: () => diagnosticId(crypto.randomUUID()),
      }),
    });
    const log = captureLog();

    expect(await remote.list()).toMatchObject({ _tag: "Ok" });

    const [theirs] = await log.settled(1);
    const [ours] = recorder.events;
    expect(ours).toMatchObject({ _tag: "ClientRequest", route: "list", status: 200 });
    expect(theirs?.request).toBeDefined();
    expect(ours).toMatchObject({ request: theirs?.request, operation: theirs?.operation });
  });

  test("pass the preflight of an app on another origin", async () => {
    const asked = [OPERATION_HEADER, REQUEST_HEADER, "Authorization", "Kushi-Api-Version"];
    for (const path of [apiPaths.list(vault), apiPaths.vaults, diagnosticsPaths.events(vault)]) {
      const response = await worker.default.fetch(`${ORIGIN}${path}`, {
        method: "OPTIONS",
        headers: {
          Origin: "https://app.example",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": asked.join(",").toLowerCase(),
        },
      });
      expect(response.status).toBe(204);
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe("https://app.example");
      // Without credentials mode, which the app does not use, `*` is any header but Authorization.
      expect(response.headers.get("Access-Control-Allow-Headers")).toBe("Authorization, *");
    }
  });
});
