import { describe, expect, test } from "vitest";
import {
  apiPaths,
  createHttpServerVault,
  type Fetch,
  type HttpInit,
} from "../http-server-vault.ts";
import { diagnosticId } from "./field.ts";
import { OPERATION_HEADER, REQUEST_HEADER } from "./http.ts";
import { createMemoryRecorder } from "./memory-recorder.ts";
import { noRecorder } from "./recorder.ts";
import { recordingFetch } from "./requests.ts";

const SERVER = "https://kushi.test";

/** A server that answers everything with `status`, and what it was asked. */
const answering = (status: number) => {
  const asked: { readonly url: string; readonly init: HttpInit }[] = [];
  const fetch: Fetch = async (url, init) => {
    asked.push({ url, init });
    return {
      status,
      headers: { get: () => null },
      arrayBuffer: async () => new ArrayBuffer(0),
      json: async () => ({ entries: [], cursor: "1", error: "not_found" }),
    };
  };
  return { asked, fetch };
};

const newId = () => diagnosticId("request-1");

describe("requests to the API", () => {
  test("carry the IDs of the operation and the request, and are recorded with them", async () => {
    const { asked, fetch } = answering(200);
    let now = 0;
    const recorder = createMemoryRecorder({ clock: { now: () => 0, elapsed: () => (now += 40) } });
    const vault = createHttpServerVault({
      server: SERVER,
      vault: "v1",
      accessToken: async () => "a-token",
      fetch: recordingFetch(fetch, { recorder, newId, operation: diagnosticId("sync-1") }),
    });

    await vault.list();

    expect(asked[0]?.init.headers).toMatchObject({
      Authorization: "Bearer a-token",
      [OPERATION_HEADER]: "sync-1",
      [REQUEST_HEADER]: "request-1",
    });
    expect(recorder.events).toMatchObject([
      {
        _tag: "ClientRequest",
        route: "list",
        method: "GET",
        status: 200,
        operation: "sync-1",
        request: "request-1",
        durationMs: 40,
      },
    ]);
  });

  test("on their own are an operation each", async () => {
    const { asked, fetch } = answering(404);
    const recorder = createMemoryRecorder();
    const send = recordingFetch(fetch, { recorder, newId });
    await send(`${SERVER}${apiPaths.file("v1", "旅行/京都.md")}`, {
      method: "PUT",
      headers: {},
      body: "內容",
    });

    const [event] = recorder.events;
    expect(event).toMatchObject({ route: "files", method: "PUT", status: 404 });
    expect(event?.operation).toBeDefined();
    expect(asked[0]?.init.headers[OPERATION_HEADER]).toBe(event?.operation);
    expect(JSON.stringify(recorder.events)).not.toMatch(/京都|%E4|內容/);
  });

  test("that never got through say so, and still fail the same way", async () => {
    const recorder = createMemoryRecorder();
    const cause = new TypeError("Failed to fetch https://kushi.test/旅行");
    const send = recordingFetch(() => Promise.reject(cause), { recorder, newId });

    await expect(send(`${SERVER}/api/vaults`, { method: "GET", headers: {} })).rejects.toBe(cause);

    expect(recorder.events).toHaveLength(1);
    expect(recorder.events[0]).toMatchObject({ route: "vaults", error: "ServerUnreachable" });
    expect(recorder.events[0]).not.toHaveProperty("status");
    expect(JSON.stringify(recorder.events)).not.toContain("旅行");
  });

  test("have no IDs when nothing is recorded", async () => {
    const { asked, fetch } = answering(200);
    const send = recordingFetch(fetch, { recorder: noRecorder, newId });
    await send(`${SERVER}/api/vaults`, { method: "GET", headers: { A: "b" } });
    expect(asked[0]?.init.headers).toEqual({ A: "b" });
  });
});

test("what is not the API is sent as it is: it answers no preflight, or holds a sign-in", async () => {
  const { asked, fetch } = answering(200);
  const recorder = createMemoryRecorder();
  const send = recordingFetch(fetch, { recorder, newId });
  const init = { method: "GET", headers: {} };
  await send(`${SERVER}/.well-known/kushi`, init);
  await send(`${SERVER}/oauth/token`, init);
  expect(asked.map((each) => each.init)).toEqual([init, init]);
  expect(recorder.events).toEqual([]);
});

test("the requests of a sync for a file are recorded only when they failed or took long; the rest always", async () => {
  let status = 200;
  let took = 10;
  let now = 0;
  const recorder = createMemoryRecorder({ clock: { now: () => 0, elapsed: () => now } });
  const asked: HttpInit[] = [];
  const fetch: Fetch = async (_url, init) => {
    asked.push(init);
    now += took;
    return {
      status,
      headers: { get: () => null },
      arrayBuffer: async () => new ArrayBuffer(0),
      json: async () => ({}),
    };
  };
  const syncing = recordingFetch(fetch, {
    recorder,
    newId,
    operation: diagnosticId("sync-1"),
    fileWithin: { ms: 5_000, elapsed: () => now },
  });
  const file = `${SERVER}/api/vaults/v1/files?path=a.md`;
  const init: HttpInit = { method: "GET", headers: {} };

  await syncing(file, init);
  expect(recorder.events).toEqual([]);
  // The server logs it all the same, as part of the sync.
  expect(asked[0]?.headers).toMatchObject({ [OPERATION_HEADER]: "sync-1" });

  await syncing(`${SERVER}/api/vaults/v1/list`, init);
  took = 6_000;
  await syncing(file, init);
  took = 10;
  status = 502;
  await syncing(file, init);

  expect(recorder.events).toMatchObject([
    { route: "list", status: 200 },
    { route: "files", status: 200, durationMs: 6_000 },
    { route: "files", status: 502 },
  ]);
});
