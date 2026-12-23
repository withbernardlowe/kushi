// What `kushi sync` tells the Diagnostic Log (診斷紀錄), from its commands,
// over HTTP to a server in memory; and that telling changes nothing else.
import { beforeEach, describe, expect, test } from "vitest";
import { isRecord } from "@kushi/core/lib/record/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { parseNotePath } from "@kushi/core/core/vault/index.ts";
import {
  EVENT_AGE_MS,
  OPERATION_HEADER,
  parsePathKey,
  parseSentEvents,
  pathToken,
  REQUEST_HEADER,
  type SentEvent,
} from "@kushi/core/sync/diagnostics/index.ts";
import { createMemoryServerVault } from "@kushi/core/sync/memory-server.ts";
import { type CliDeps, runCli } from "./cli.ts";
import type { DiagnosticStore } from "./diagnostic-store.ts";
import { createCliDiagnostics, FINISH_MS } from "./diagnostics.ts";
import { httpOpenServer } from "./http-server.ts";
import {
  createHttpServer,
  createMemoryDiagnosticStore,
  createMemoryFolders,
  createMemoryServers,
  createMemoryStore,
} from "./testing.ts";

const SERVER = "https://kushi.example.com";
const DIR = "/home/someone/vault";
const AT = new Date(2026, 11, 10, 9, 5);
const KEY = parsePathKey("ab".repeat(32)) ?? panic("a key");

const path = (raw: string) => {
  const parsed = parseNotePath(raw);
  return parsed._tag === "Ok" ? parsed.value : panic(`bad path ${raw}`);
};

type Options = { readonly there?: Record<string, string>; readonly here?: Record<string, string> };

/** A computer with a folder bound to a vault, and its server. */
const world = async ({ there = {}, here = {} }: Options = {}) => {
  const vault = createMemoryServerVault({ files: there });
  const server = createHttpServer(vault);
  const store = createMemoryStore();
  await store.saveTokens(SERVER, { accessToken: "token-1" });
  await store.saveBinding(DIR, { server: SERVER, vault: "vault-1" });
  const folders = createMemoryFolders();
  const write = async (raw: string, text: string) => {
    const local = folders.at(DIR);
    await local.write(path(raw), encodeUtf8(text), local.hashOf(path(raw)));
  };
  for (const [raw, text] of Object.entries(here)) await write(raw, text);
  let elapsed = 0;
  const clock = {
    now: AT.getTime(),
    pass: (ms: number) => {
      elapsed += ms;
    },
  };
  let diagnosticStore = createMemoryDiagnosticStore(() => clock.now);
  let commands = 0;
  /** How long commands waited at their end for what they recorded to be sent. */
  const waits: number[] = [];

  const kushi = async (
    argv: readonly string[],
    { recorded = true, ...overrides }: Partial<CliDeps> & { readonly recorded?: boolean } = {},
  ) => {
    const out: string[] = [];
    const errors: string[] = [];
    const prefix = `command-${++commands}`;
    let ids = 0;
    const code = await runCli(argv, {
      cwd: DIR,
      store,
      openFolder: folders.openFolder,
      stdout: (text) => out.push(text),
      stderr: (text) => errors.push(text),
      openServer: httpOpenServer(server.fetch),
      auth: createMemoryServers().auth,
      now: () => AT,
      platform: "linux",
      choose: async () => 0,
      sleep: async () => {},
      ...(recorded
        ? {
            diagnostics: createCliDiagnostics({
              store: diagnosticStore,
              fetch: server.fetch,
              environment: "development",
              commit: "abc1234",
              now: () => clock.now,
              elapsed: () => elapsed,
              newId: () => `${prefix}-${++ids}`,
              after: () => () => undefined,
              // The time for sending is over at once when the server says nothing.
              sleep: (ms, signal) =>
                new Promise((resolve) => {
                  waits.push(ms);
                  if (server.diagnostics === "silent") setTimeout(resolve, 0);
                  signal?.addEventListener("abort", () => resolve());
                }),
            }),
          }
        : {}),
      ...overrides,
    });
    return { code, out: out.join("\n"), err: errors.join("\n") };
  };

  /** The events the server took, oldest first. */
  const events = (): SentEvent[] =>
    server.batches.flatMap((batch) =>
      isRecord(batch) && Array.isArray(batch["events"]) ? parseSentEvents(batch["events"]) : [],
    );
  return {
    vault,
    server,
    kushi,
    write,
    clock,
    waits,
    events,
    of: (tag: SentEvent["_tag"]) => events().filter((event) => event._tag === tag),
    /** Uses `made` to keep what is recorded. */
    keepIn: (made: (store: DiagnosticStore) => DiagnosticStore) => {
      diagnosticStore = made(diagnosticStore);
    },
  };
};

/** Stops `kushi sync --watch` at its `last` look; `each` runs before every look. */
const watching = (last: number, each: (look: number) => Promise<void> | void) => {
  const stop = new AbortController();
  let looks = 0;
  const sleep = async (ms: number, signal?: AbortSignal) => {
    // Any other wait is for what the test does not wait for, as connecting again.
    if (ms !== 5_000) {
      return new Promise<void>((resolve) => {
        signal?.addEventListener("abort", () => resolve());
      });
    }
    looks += 1;
    await each(looks);
    if (looks === last) stop.abort();
    return undefined;
  };
  return { sleep, signal: stop.signal };
};
const WATCH = ["sync", "--watch", "--interval", "5"];

describe("kushi sync", () => {
  test("sends what its sync did, as the app does, from the CLI of this device", async () => {
    const w = await world({ there: { "a.md": "one" }, here: { "b.md": "two two" } });

    expect((await w.kushi(["sync"])).code).toBe(0);

    expect(w.of("Sync")).toEqual([
      expect.objectContaining({
        source: "cli",
        device: "this-computer",
        environment: "development",
        commit: "abc1234",
        vault: "vault-1",
        scope: "full",
        triggers: ["open"],
        outcome: "ok",
        files: 2,
        differing: 2,
        done: 2,
        uploaded: 1,
        uploadedBytes: 7,
        downloaded: 1,
        downloadedBytes: 3,
      }),
    ]);
    expect(w.of("SyncStarted")).toHaveLength(1);
  });

  test("its requests carry the sync's ID and one of their own", async () => {
    const w = await world({ here: { "b.md": "two" } });

    await w.kushi(["sync"]);

    const [sync] = w.of("Sync");
    const inSync = w.server.requests.filter(({ url }) =>
      /\/(?:list|files|reports)\b/.test(new URL(url).pathname),
    );
    const own = inSync.map(({ init }) => init.headers[REQUEST_HEADER]);
    expect(inSync.length).toBeGreaterThan(1);
    expect(new Set(inSync.map(({ init }) => init.headers[OPERATION_HEADER]))).toEqual(
      new Set([sync?.operation]),
    );
    expect(own).not.toContain(undefined);
    expect(new Set(own).size).toBe(own.length);
    expect(w.of("ClientRequest")).toContainEqual(
      expect.objectContaining({ route: "list", status: 200, operation: sync?.operation }),
    );
    // Those of the Diagnostic Log are of no operation, and are not told of.
    const log = w.server.requests.find(({ url }) => url.endsWith("/diagnostics"));
    expect(log?.init.headers[OPERATION_HEADER]).toBeUndefined();
  });

  test("tells of a file the server failed on, and why", async () => {
    const w = await world({ here: { "b.md": "two" } });
    w.server.uploadsFail = 503;

    expect((await w.kushi(["sync"])).code).toBe(4);

    expect(w.of("SyncFile")).toEqual([
      expect.objectContaining({
        action: "upload",
        error: "ServerFailed",
        status: 503,
      }),
    ]);
    expect(w.of("SyncFile")[0]).toHaveProperty("path.token", pathToken(KEY, "file", path("b.md")));
    expect(w.of("Sync")).toEqual([expect.objectContaining({ outcome: "ok", unsynced: 1 })]);
  });

  test("tells of a server it could not reach, once it can", async () => {
    const w = await world();
    const down = httpOpenServer(async () => Promise.reject(new Error("offline")));
    w.server.diagnostics = "down";
    expect((await w.kushi(["sync"], { openServer: down })).code).toBe(4);
    expect(w.events()).toEqual([]);

    w.server.diagnostics = "takes";
    await w.kushi(["sync"]);

    expect(w.of("Sync")).toEqual([
      expect.objectContaining({
        scope: "full",
        triggers: ["open"],
        outcome: "failed",
        error: "ServerUnreachable",
      }),
    ]);
    // The one after it had nothing to do.
    expect(w.of("IdleSyncs")).toEqual([expect.objectContaining({ times: 1 })]);
  });

  test("what could not be sent for seven days is not sent", async () => {
    const w = await world({ here: { "b.md": "two" } });
    w.server.diagnostics = "down";
    await w.kushi(["sync"]);
    w.clock.now += EVENT_AGE_MS + 1;
    w.server.diagnostics = "takes";

    await w.kushi(["sync"]);

    expect(w.of("Sync")).toEqual([]);
    expect(w.of("IdleSyncs")).toHaveLength(1);
  });

  test("neither the names of files and folders nor what is in them leave the computer", async () => {
    const w = await world({
      there: { "密室藍圖/密室筆記.md": "密室內容", "密室同名.md": "密室那邊" },
      here: { "密室草稿/密室新的.md": "密室這邊", "密室同名.md": "密室不同" },
    });
    w.server.uploadsFail = 500;
    await w.kushi(["sync"]);
    w.server.uploadsFail = undefined;
    await w.kushi(["sync"]);

    const sent = JSON.stringify(w.server.batches);
    expect(w.of("SyncFile").length).toBeGreaterThan(0);
    expect(sent).not.toContain("密室");
    expect(sent).not.toContain(encodeURIComponent("密室"));
    expect(sent).not.toContain("someone");
    expect(sent).not.toContain("token-1");
  });
});

describe("kushi sync --watch", () => {
  test("tells what asked for each sync, and of a look that found a change", async () => {
    const w = await world({ there: { "a.md": "one" } });

    await w.kushi(
      WATCH,
      watching(3, async (look) => {
        w.clock.now += 5_000;
        if (look === 1) await w.write("b.md", "two");
      }),
    );

    expect(w.of("Sync")).toEqual([
      expect.objectContaining({ triggers: ["open"], downloaded: 1 }),
      expect.objectContaining({ triggers: ["look"], uploaded: 1 }),
    ]);
    expect(w.of("FolderLook")).toEqual([
      expect.objectContaining({ trigger: "look", changed: true }),
    ]);
  });

  test("syncs with nothing to do are told of as one", async () => {
    const w = await world();

    // Files that are excluded: each has the folder synced, and none has anything to do.
    await w.kushi(
      WATCH,
      watching(7, async (look) => {
        if (look % 2 === 1) await w.write(`.trash/${look}.md`, "gone");
      }),
    );

    expect(w.of("Sync")).toEqual([]);
    expect(w.of("SyncStarted")).toEqual([]);
    expect(w.of("IdleSyncs")).toEqual([
      expect.objectContaining({ scope: "full", triggers: ["open", "look"], times: 4 }),
    ]);
  });
});

describe("the command does the same whatever becomes of what it records", () => {
  const SIDES: Options = {
    there: { "a.md": "one", "same.md": "there" },
    here: { "b.md": "two", "same.md": "here" },
  };
  type World = Awaited<ReturnType<typeof world>>;
  const run = async (w: World, recorded: boolean) => {
    const first = await w.kushi(["sync"], { recorded });
    w.server.uploadsFail = 500;
    await w.write("c.md", "three");
    return [first, await w.kushi(["sync"], { recorded })];
  };
  let without: Awaited<ReturnType<typeof run>>;
  beforeEach(async () => {
    without = await run(await world(SIDES), false);
  });

  test.each(["takes", "old", "down", "silent"] as const)(
    "when the server's Diagnostic Log is: %s",
    async (diagnostics) => {
      const w = await world(SIDES);
      w.server.diagnostics = diagnostics;

      expect(await run(w, true)).toEqual(without);
      expect(without.map(({ code }) => code)).toEqual([0, 4]);
    },
  );

  test("when the disk refuses, or the store itself is broken", async () => {
    const w = await world(SIDES);
    const broken = async () => panic("broken");
    w.keepIn(() => ({
      events: { add: broken, read: broken, remove: broken },
      inVault: broken,
      exclusively: broken,
      device: broken,
      readKey: broken,
      writeKey: broken,
    }));

    expect(await run(w, true)).toEqual(without);
  });

  // Even given up, a connection being made keeps the program going until it times out.
  test.each([
    ["at all", () => true],
    ["any more once it syncs", (url: string) => url.includes("/api/")],
  ])("it does not try to send to a server it cannot reach %s", async (_, lost) => {
    const w = await world(SIDES);
    const openServer = httpOpenServer(async (url, init) =>
      lost(url) ? Promise.reject(new Error("timed out")) : w.server.fetch(url, init),
    );

    expect((await w.kushi(["sync"], { openServer })).code).toBe(4);

    expect(w.server.requests.filter(({ url }) => url.includes("/api/"))).toEqual([]);
  });

  test("it waits a short while for a server that says nothing", async () => {
    const w = await world(SIDES);
    w.server.diagnostics = "silent";

    await w.kushi(["sync"]);

    expect(w.waits).toEqual([FINISH_MS]);
    expect(FINISH_MS).toBeLessThanOrEqual(3_000);
  });
});

test("a command that syncs nothing records and sends nothing", async () => {
  const w = await world();

  expect((await w.kushi(["status"])).code).toBe(0);

  expect(w.server.requests.filter(({ url }) => /diagnostics|path-key/.test(url))).toEqual([]);
  expect(w.waits).toEqual([]);
});
