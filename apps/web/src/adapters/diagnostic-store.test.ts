import { afterEach, describe, expect, test, vi } from "vitest";
import { panic } from "@kushi/core/lib/result/index.ts";
import {
  bytesOf,
  type DiagnosticEvent,
  parseDiagnosticEvent,
  parsePathKey,
} from "@kushi/core/sync/diagnostics/index.ts";
import { indexedDbDiagnosticStore } from "./diagnostic-store.ts";

const SERVER = "https://kushi.test";
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 10);

const eventAt = (at: number, id = `e${at}`): DiagnosticEvent =>
  parseDiagnosticEvent({
    _tag: "ServerRequest",
    id,
    at,
    source: "app",
    environment: "development",
    route: "files",
    durationMs: 1,
    path: { kind: "file", path: "旅行/京都.md" },
  }) ?? panic("an event");

const kept = (event: DiagnosticEvent, server: string | undefined = SERVER) => ({ event, server });
const idsOf = (events: readonly DiagnosticEvent[]) => events.map(({ id }) => id);

/** A store in a database of its own, and what opens it again as a reload does. */
const setUp = (bytes?: number) => {
  const database = `diagnostics-${crypto.randomUUID()}`;
  let now = NOW;
  const open = () =>
    indexedDbDiagnosticStore({
      database,
      now: () => now,
      ...(bytes === undefined ? {} : { bytes }),
    });
  return { store: open(), open, pass: (ms: number) => (now += ms) };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the events kept in the browser (裝置上的暫存)", () => {
  test("are there after a reload, whole, oldest first, by where they go", async () => {
    const { store, open } = setUp();
    await store.events.add([kept(eventAt(NOW + 2)), kept(eventAt(NOW + 1))]);
    await store.events.add([{ event: eventAt(NOW + 3), server: undefined }]);

    const { events } = open();
    expect(await events.read(SERVER, 10)).toEqual([eventAt(NOW + 1), eventAt(NOW + 2)]);
    expect(await events.read(undefined, 10)).toEqual([eventAt(NOW + 3)]);
    expect(await events.read("https://other.test", 10)).toEqual([]);
  });

  test("are read a page at a time, also those of the same moment", async () => {
    const { store } = setUp();
    await store.events.add(["a", "b", "c"].map((id) => kept(eventAt(NOW, id))));
    const first = await store.events.read(SERVER, 2);
    expect(idsOf(first)).toEqual(["a", "b"]);
    expect(idsOf(await store.events.read(SERVER, 2, first[1]))).toEqual(["c"]);
  });

  test("go when removed, and after seven days", async () => {
    const { store, pass } = setUp();
    await store.events.add([kept(eventAt(NOW)), kept(eventAt(NOW + 1)), kept(eventAt(NOW + DAY))]);
    await store.events.remove([kept(eventAt(NOW))]);
    expect(await store.events.read(SERVER, 10)).toHaveLength(2);
    pass(7 * DAY + 2);
    expect(idsOf(await store.events.read(SERVER, 10))).toEqual([`e${NOW + DAY}`]);
  });

  test("are at most so many bytes: the oldest go first, wherever they were to go", async () => {
    const size = bytesOf(eventAt(NOW));
    const { store } = setUp(size * 10);
    await store.events.add([{ event: eventAt(NOW), server: undefined }]);
    for (let at = NOW + 1; at < NOW + 10; at += 1) await store.events.add([kept(eventAt(at))]);
    expect(await store.events.read(undefined, 20)).toHaveLength(1);

    // Room made by removing counts.
    await store.events.remove([kept(eventAt(NOW + 9))]);
    await store.events.add([kept(eventAt(NOW + 10))]);
    expect(await store.events.read(undefined, 20)).toHaveLength(1);

    await store.events.add([kept(eventAt(NOW + 11))]);
    expect(await store.events.read(undefined, 20)).toEqual([]);
    const left = await store.events.read(SERVER, 20);
    expect(left.length).toBeLessThanOrEqual(9);
    expect(left.at(-1)?.at).toBe(NOW + 11);
  });

  test("are let go before a problem marker, however old it is", async () => {
    const { store } = setUp(bytesOf(eventAt(NOW)) * 5);
    const marker =
      parseDiagnosticEvent({
        _tag: "ProblemMarker",
        id: "marker",
        at: NOW,
        source: "app",
        environment: "development",
        code: "K7M-3QX",
      }) ?? panic("an event");
    await store.events.add([kept(marker)]);
    for (let at = NOW + 1; at < NOW + 20; at += 1) await store.events.add([kept(eventAt(at))]);
    const left = idsOf(await store.events.read(SERVER, 30));
    expect(left[0]).toBe("marker");
    expect(left.at(-1)).toBe(`e${NOW + 19}`);
    expect(left.length).toBeLessThan(8);
  });

  test("written by two tabs at once are all kept", async () => {
    const { store, open } = setUp();
    const other = open();
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        (index % 2 === 0 ? store : other).events.add([kept(eventAt(NOW + index))]),
      ),
    );
    expect(await store.events.read(SERVER, 50)).toHaveLength(20);
  });
});

test("the keys for path tokens are kept by vault", async () => {
  const { store, open } = setUp();
  const key = parsePathKey("ab".repeat(32)) ?? panic("a key");
  await store.writeKey({ server: SERVER, vault: "travel" }, key);
  expect(await open().readKey({ server: SERVER, vault: "travel" })).toBe(key);
  expect(await open().readKey({ server: SERVER, vault: "work" })).toBeUndefined();
  expect(await open().readKey({ vault: "travel" })).toBeUndefined();
});

test("a key made here is the first one made, in every tab and after a reload", async () => {
  const { store, open } = setUp();
  const [one, two] = ["ab", "cd"].map((pair) => parsePathKey(pair.repeat(32)) ?? panic("a key"));
  const made = await Promise.all([
    store.keepKey({}, one ?? panic("a key")),
    open().keepKey({}, two ?? panic("a key")),
  ]);
  expect(made[0]).toBe(made[1]);
  expect(await open().readKey({})).toBe(made[0]);
});

test("a browser that refuses storage keeps nothing, without an error", async () => {
  vi.spyOn(indexedDB, "open").mockImplementation(() => {
    // oxlint-disable-next-line kushi/no-throw -- as a browser with site data blocked does
    throw new DOMException("refused", "SecurityError");
  });
  const { store } = setUp();
  expect(await store.events.add([kept(eventAt(NOW))])).toBe(false);
  await store.events.remove([kept(eventAt(NOW))]);
  expect(await store.events.read(SERVER, 10)).toEqual([]);
  expect(await store.readKey({ server: SERVER, vault: "travel" })).toBeUndefined();
  const key = parsePathKey("ab".repeat(32)) ?? panic("a key");
  expect(await store.keepKey({}, key)).toBeUndefined();
});
