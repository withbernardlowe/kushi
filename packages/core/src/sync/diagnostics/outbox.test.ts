import { describe, expect, test } from "vitest";
import { createManualClock } from "../../core/saving/manual-clock.ts";
import { notePath } from "../../core/vault/vault-contract.ts";
import { panic } from "../../lib/result/index.ts";
import type { NewEvent, SentEvent } from "./event.ts";
import { createMemoryEventBuffer, type EventBuffer, type VaultPlace } from "./event-buffer.ts";
import { diagnosticId, fileAt } from "./field.ts";
import { createOutbox, type PostOutcome } from "./outbox.ts";
import { parsePathKey, type PathKey, pathToken } from "./path-token.ts";
import { parseMarkerCode } from "./marker-code.ts";
import { createRecorder } from "./recorder.ts";

const SERVER = "https://kushi.test";
const TRAVEL: VaultPlace = { server: SERVER, vault: "travel" };
const KEY = parsePathKey("ab".repeat(32)) ?? panic("a key");

const request = (status: number, extra: Partial<NewEvent<"ServerRequest">> = {}): NewEvent => ({
  _tag: "ServerRequest",
  route: "files",
  durationMs: 1,
  status,
  ...extra,
});

/** A device with an outbox, and the server it sends to. */
const device = ({ buffer }: { readonly buffer?: EventBuffer } = {}) => {
  const clock = createManualClock();
  const now = () => clock.now().getTime();
  const kept = buffer ?? createMemoryEventBuffer({ now });
  const batches: { server: string; vault: string; events: readonly SentEvent[] }[] = [];
  /** How the server answers, for a test to change. */
  const answers: { answer: PostOutcome | "never"; key: PathKey | "unsupported" | undefined } = {
    answer: "taken",
    key: KEY,
  };
  const server = Object.assign(answers, {
    keyAsked: 0,
    /** The vaults this device may not read. */
    closed: new Set<string>(),
    batches,
    events: () => batches.flatMap((batch) => batch.events),
    statuses: () =>
      batches.flatMap((batch) =>
        batch.events.map((event) => (event._tag === "ServerRequest" ? event.status : undefined)),
      ),
  });
  let ids = 0;
  const outbox = createOutbox({
    buffer: kept,
    after: clock.after,
    exclusively: (run) => run(),
    pathKey: async (_, vault) => {
      server.keyAsked += 1;
      return server.closed.has(vault) ? "forbidden" : server.key;
    },
    post: async (origin, vault, events) => {
      if (server.closed.has(vault)) return "forbidden";
      batches.push({ server: origin, vault, events });
      return server.answer === "never" ? new Promise(() => undefined) : server.answer;
    },
  });
  const recorderFor = (place?: VaultPlace) =>
    createRecorder({
      clock: { now, elapsed: now },
      newId: () => diagnosticId(`event-${String(++ids).padStart(4, "0")}`) ?? panic("an ID"),
      origin: () => ({ source: "app", environment: "development" }),
      write: (event) => outbox.keep(event, place),
    });
  /** Moves time forward, and lets what came due run. */
  const pass = async (ms: number) => {
    clock.advance(ms);
    await settle();
  };
  return { clock, buffer: kept, outbox, server, recorder: recorderFor(), recorderFor, pass };
};

/** Lets promises under way run on. */
const settle = async () => {
  for (let turn = 0; turn < 100; turn += 1) await Promise.resolve();
};

describe("sending events (診斷紀錄)", () => {
  test("happens now and then, a batch at a time, once each", async () => {
    const { outbox, recorder, server, pass } = device();
    outbox.openVault(TRAVEL);
    await pass(5_000);
    recorder.record(request(200));
    recorder.record(request(201));
    expect(server.batches).toEqual([]);

    await pass(60_000);
    expect(server.batches).toHaveLength(1);
    expect(server.batches[0]).toMatchObject({ server: SERVER, vault: "travel" });
    expect(server.events()[0]).toMatchObject({ status: 200, vault: "travel" });
    expect(server.statuses()).toEqual([200, 201]);

    await pass(600_000);
    expect(server.batches).toHaveLength(1);
  });

  test("can be asked for at once, also of what is recorded while it goes on", async () => {
    const { outbox, recorder, server } = device();
    outbox.openVault(TRAVEL);
    recorder.record(request(200));
    const first = outbox.send();
    recorder.record(request(201));
    const second = outbox.send();
    await Promise.all([first, second]);
    expect(server.statuses()).toEqual([200, 201]);
  });

  test("splits many into batches a server takes", async () => {
    const { outbox, recorder, server } = device();
    outbox.openVault(TRAVEL);
    for (let status = 0; status < 250; status += 1) recorder.record(request(status));
    await outbox.send();
    expect(server.batches.length).toBeGreaterThanOrEqual(3);
    expect(server.statuses()).toEqual([...Array(250).keys()]);
    for (const { events } of server.batches) {
      expect(events.length).toBeLessThanOrEqual(100);
      expect(JSON.stringify(events).length).toBeLessThan(50_000);
    }
  });

  test("failed is tried again later each time, with the same event IDs", async () => {
    const { outbox, recorder, server, pass } = device();
    outbox.openVault(TRAVEL);
    recorder.record(request(200));
    server.answer = "failed";
    await outbox.send();
    expect(server.batches).toHaveLength(1);

    await pass(14_999);
    expect(server.batches).toHaveLength(1);
    await pass(1);
    expect(server.batches).toHaveLength(2);
    await pass(29_999);
    expect(server.batches).toHaveLength(2);
    server.answer = "taken";
    await pass(1);
    expect(server.batches).toHaveLength(3);
    expect(new Set(server.events().map((event) => event.id)).size).toBe(1);

    await pass(3_600_000);
    expect(server.batches).toHaveLength(3);
  });

  test("a request without an answer counts as failed after a while", async () => {
    const { outbox, recorder, server, pass } = device();
    outbox.openVault(TRAVEL);
    recorder.record(request(200));
    server.answer = "never";
    const sent = outbox.send();
    await settle();
    await pass(30_000);
    expect(await sent).toBe("failed");
  });

  test("a batch the server refuses as it is goes, and does not hold up the rest", async () => {
    const { outbox, recorder, server } = device();
    outbox.openVault(TRAVEL);
    recorder.record(request(200));
    server.answer = "refused";
    await outbox.send();
    recorder.record(request(201));
    server.answer = "taken";
    await outbox.send();
    expect(server.statuses()).toEqual([200, 201]);
  });

  test("an older server is not asked again, and nothing is lost for a later one", async () => {
    for (const older of ["key", "events"] as const) {
      const { buffer, outbox, recorder, server, pass } = device();
      if (older === "key") server.key = "unsupported";
      else server.answer = "unsupported";
      outbox.openVault(TRAVEL);
      recorder.record(request(200));
      expect(await outbox.send()).toBe("unsupported");
      const asked = server.batches.length + server.keyAsked;
      recorder.record(request(201));
      await pass(3_600_000);
      await outbox.send();
      expect(server.batches.length + server.keyAsked).toBe(asked);
      expect(await buffer.read(SERVER, 10)).toHaveLength(2);
    }
  });

  test("the vault's key is asked for as the vault opens, though nothing waits", async () => {
    const { outbox, server, pass } = device();
    outbox.openVault(TRAVEL);
    await pass(5_000);
    expect(server.keyAsked).toBe(1);
    expect(server.batches).toEqual([]);
  });
});

describe("a vault this device may not read any more", () => {
  const path = fileAt(notePath("旅行/京都.md"));
  const WORK: VaultPlace = { server: SERVER, vault: "work" };

  test("keeps its events, and does not hold up the other vaults' or a later round", async () => {
    const { buffer, outbox, recorder, recorderFor, server, pass } = device();
    server.closed.add("work");
    // More than a page, so that the open vault's come on a later one.
    for (let count = 0; count < 120; count += 1) {
      recorderFor(WORK).record(request(500, count % 2 === 0 ? {} : { path }));
    }
    outbox.openVault(TRAVEL);
    recorder.record(request(200));

    expect(await outbox.send()).toBe("sent");
    expect(server.statuses()).toEqual([200]);
    expect(await buffer.read(SERVER, 200)).toHaveLength(120);

    recorder.record(request(201));
    await pass(60_000);
    expect(server.statuses()).toEqual([200, 201]);

    server.closed.clear();
    await outbox.send();
    expect(server.events()).toHaveLength(122);
  });

  test("is asked about later each time when it is the open one, and the others' go", async () => {
    const { outbox, recorder, recorderFor, server, pass } = device();
    server.closed.add("travel");
    outbox.openVault(TRAVEL);
    recorder.record(request(200));
    recorderFor(WORK).record(request(201));

    expect(await outbox.send()).toBe("failed");
    expect(server.statuses()).toEqual([201]);

    const asked = server.keyAsked;
    await pass(14_999);
    expect(server.keyAsked).toBe(asked);
    server.closed.clear();
    await pass(1);
    expect(server.statuses()).toEqual([201, 200]);
  });
});

describe("paths", () => {
  const path = notePath("旅行/京都.md");

  test("leave only as tokens, and wait for the vault's key", async () => {
    const { outbox, recorder, server } = device();
    server.key = undefined;
    outbox.openVault(TRAVEL);
    recorder.record(request(200, { path: fileAt(path) }));
    recorder.record(request(201));
    expect(await outbox.send()).toBe("failed");
    expect(server.statuses()).toEqual([201]);

    server.key = KEY;
    expect(await outbox.send()).toBe("sent");
    expect(server.statuses()).toEqual([201, 200]);
    expect(server.events()[1]).toMatchObject({ path: { token: pathToken(KEY, "file", path) } });
    expect(JSON.stringify(server.batches)).not.toMatch(/旅行|京都/);
  });

  test("held back do not keep later pages from going", async () => {
    const { outbox, recorder, server } = device();
    server.key = undefined;
    outbox.openVault(TRAVEL);
    for (let count = 0; count < 150; count += 1) {
      recorder.record(request(count, { path: fileAt(path) }));
    }
    recorder.record(request(999));
    await outbox.send();
    expect(server.statuses()).toEqual([999]);
  });
});

describe("where events go", () => {
  test("events of a local vault go nowhere, also once a vault on a server is open", async () => {
    const { outbox, recorder, server, pass } = device();
    outbox.openVault({});
    recorder.record(request(200));
    await pass(3_600_000);
    expect(await outbox.send()).toBe("idle");
    outbox.openVault(TRAVEL);
    await outbox.send();
    expect(server.batches).toEqual([]);
  });

  test("events from before any vault is open go with the one that opens", async () => {
    const { outbox, recorder, server, pass } = device();
    recorder.record(request(200));
    await pass(3_000);
    outbox.openVault(TRAVEL);
    await outbox.send();
    expect(server.events()).toMatchObject([{ status: 200, vault: "travel" }]);
    await outbox.send();
    expect(server.batches).toHaveLength(1);

    const local = device();
    local.recorder.record(request(200));
    await local.pass(3_000);
    local.outbox.openVault({});
    local.outbox.openVault(TRAVEL);
    await local.outbox.send();
    expect(local.server.batches).toEqual([]);
  });

  test("events of another server's vault wait until that server is the one in use", async () => {
    const { outbox, recorderFor, server } = device();
    const elsewhere: VaultPlace = { server: "https://other.test", vault: "work" };
    outbox.openVault(TRAVEL);
    recorderFor(elsewhere).record(request(200));
    await outbox.send();
    expect(server.batches).toEqual([]);
    outbox.openVault(elsewhere);
    await outbox.send();
    expect(server.batches).toMatchObject([{ server: "https://other.test", vault: "work" }]);
  });
});

describe("a problem marker (問題標記) where storage refuses to keep it", () => {
  const refusing: EventBuffer = {
    add: async () => false,
    read: async () => [],
    remove: async () => undefined,
  };
  const marker: NewEvent = {
    _tag: "ProblemMarker",
    code: parseMarkerCode("K7M-3QX") ?? panic("a code"),
  };

  test("goes from memory, once, in the vault it is about", async () => {
    const { outbox, recorder, server } = device({ buffer: refusing });
    outbox.openVault(TRAVEL);
    recorder.record(request(200));
    recorder.record(marker);
    expect(await outbox.send()).toBe("sent");
    expect(server.batches).toMatchObject([{ vault: "travel", events: [{ code: "K7M-3QX" }] }]);
    await outbox.send();
    expect(server.batches).toHaveLength(1);
  });

  test("is tried again while the program runs when the server cannot be reached", async () => {
    const { outbox, recorder, server, pass } = device({ buffer: refusing });
    outbox.openVault(TRAVEL);
    recorder.record(marker);
    server.answer = "failed";
    expect(await outbox.send()).toBe("failed");
    server.answer = "taken";
    await pass(15_000);
    expect(server.batches).toHaveLength(2);
    await outbox.send();
    expect(server.batches).toHaveLength(2);
  });

  test("of a local vault stays here", async () => {
    const { outbox, recorder, server } = device({ buffer: refusing });
    outbox.openVault({});
    recorder.record(marker);
    await outbox.flush();
    outbox.openVault(TRAVEL);
    await outbox.send();
    expect(server.batches).toEqual([]);
  });
});

describe("what a device keeps", () => {
  test("failing even with a defect loses only the events", async () => {
    const broken: EventBuffer = {
      add: () => Promise.reject(new Error("a defect")),
      read: () => Promise.reject(new Error("a defect")),
      remove: () => Promise.reject(new Error("a defect")),
    };
    const { outbox, recorder } = device({ buffer: broken });
    outbox.openVault(TRAVEL);
    recorder.record(request(200));
    await outbox.flush();
    expect(await outbox.send()).toBe("failed");
  });

  test("is there after a reload, for seven days", async () => {
    const first = device();
    first.outbox.openVault(TRAVEL);
    first.recorder.record(request(200));
    await first.pass(1_000);
    first.outbox.stop();

    const second = device({ buffer: first.buffer });
    second.outbox.openVault(TRAVEL);
    await second.outbox.send();
    expect(second.server.statuses()).toEqual([200]);

    const day = 24 * 60 * 60 * 1000;
    const local = device();
    local.outbox.openVault({});
    local.recorder.record(request(200));
    await local.pass(6 * day);
    local.recorder.record(request(201));
    await local.pass(1_000);
    expect(await local.buffer.read(undefined, 10)).toHaveLength(2);
    await local.pass(day);
    expect(await local.buffer.read(undefined, 10)).toMatchObject([{ status: 201 }]);
  });

  test("is at most so many bytes: the oldest goes first", async () => {
    const clock = createManualClock();
    const buffer = createMemoryEventBuffer({ now: () => clock.now().getTime(), bytes: 5_000 });
    const { outbox, recorder } = device({ buffer });
    outbox.openVault({});
    for (let status = 0; status < 100; status += 1) recorder.record(request(status));
    await outbox.flush();
    const left = await buffer.read(undefined, 100);
    expect(left.length).toBeGreaterThan(10);
    expect(left.length).toBeLessThan(40);
    expect(left.at(-1)).toMatchObject({ status: 99 });
    expect(JSON.stringify(left).length).toBeLessThan(5_500);
  });
});
