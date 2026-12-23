// The Diagnostic Log's files on disk, as several `kushi` commands at once use
// them: each `open()` is one command.
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { panic } from "@kushi/core/lib/result/index.ts";
import {
  bytesOf,
  type DiagnosticEvent,
  EVENT_AGE_MS,
  type KeptEvent,
  parseDiagnosticEvent,
  parsePathKey,
} from "@kushi/core/sync/diagnostics/index.ts";
import { nodeDiagnosticStore } from "./diagnostic-store.ts";

const SERVER = "https://kushi.example.com";
const NOW = Date.UTC(2026, 11, 10);

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

const tempDir = async () => {
  const root = await mkdtemp(join(tmpdir(), "kushi-diagnostics-"));
  roots.push(root);
  return root;
};

const world = async (bytes?: number) => {
  const configDir = await tempDir();
  const clock = { now: NOW };
  const open = () =>
    nodeDiagnosticStore(configDir, {
      now: () => clock.now,
      ...(bytes === undefined ? {} : { bytes }),
    });
  return { configDir, clock, open };
};

const kept = (id: string, at = NOW): KeptEvent => ({
  event:
    parseDiagnosticEvent({
      _tag: "FolderLook",
      id,
      at,
      source: "cli",
      environment: "development",
      vault: "vault-1",
      trigger: "look",
      changed: true,
      durationMs: 5,
    }) ?? panic("an event"),
  server: SERVER,
});

const ids = (events: readonly DiagnosticEvent[]) => events.map((event) => event.id);

type Store = ReturnType<typeof nodeDiagnosticStore>;

/** What a command that sends now would send. */
const waiting = async (store: Store) =>
  ids((await store.exclusively(() => store.events.read(SERVER, 100))) ?? []);

const filesUnder = async (dir: string) =>
  (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));

test("events wait on disk for a later command, oldest first, until they are sent", async () => {
  const { open } = await world();
  await open().events.add([kept("b", NOW - 1), kept("a", NOW - 2)]);
  await open().events.add([kept("c")]);

  const later = open();
  expect(await waiting(later)).toEqual(["a", "b", "c"]);
  await later.exclusively(() => later.events.remove([kept("a", NOW - 2), kept("c")]));

  expect(await waiting(open())).toEqual(["b"]);
});

test("a page follows the one before it", async () => {
  const { open } = await world();
  const store = open();
  await store.events.add([kept("a", NOW - 2), kept("b", NOW - 1), kept("c")]);

  const pages = await store.exclusively(async () => {
    const first = await store.events.read(SERVER, 2);
    return [ids(first), ids(await store.events.read(SERVER, 2, first.at(-1)))];
  });

  expect(pages).toEqual([["a", "b"], ["c"]]);
});

test("two commands that send at once never send the same event", async () => {
  const { open } = await world();
  const all = Array.from({ length: 30 }, (_, index) => `event-${index}`);
  for (const id of all) await open().events.add([kept(id)]);

  const sent = await Promise.all(
    [open(), open(), open()].map((store) =>
      store.exclusively(async () => {
        const events = await store.events.read(SERVER, 100);
        await store.events.remove(events.map((event) => ({ event, server: SERVER })));
        return ids(events);
      }),
    ),
  );

  expect(sent.flatMap((each) => each ?? []).toSorted()).toEqual(all.toSorted());
  expect(await waiting(open())).toEqual([]);
});

test("what one command records while another sends is kept", async () => {
  const { open } = await world();
  const [sender, recorder] = [open(), open()];
  await sender.events.add([kept("before")]);

  await sender.exclusively(async () => {
    const events = await sender.events.read(SERVER, 100);
    await recorder.events.add([kept("meanwhile")]);
    await sender.events.remove(events.map((event) => ({ event, server: SERVER })));
  });

  expect(await waiting(open())).toEqual(["meanwhile"]);
});

test("what a command killed while sending held is sent by another, once that is certain", async () => {
  const { open, clock } = await world();
  const killed = open();
  await killed.events.add([kept("a")]);
  void killed.exclusively(() => new Promise(() => undefined));
  await expect.poll(() => waiting(open())).toEqual([]);

  clock.now += 60 * 60_000;

  expect(await waiting(open())).toEqual(["a"]);
});

test("events are kept for seven days", async () => {
  const { configDir, open, clock } = await world();
  await open().events.add([kept("old")]);
  clock.now += EVENT_AGE_MS + 1;
  await open().events.add([kept("new", clock.now)]);

  expect(await waiting(open())).toEqual(["new"]);
  expect(await filesUnder(configDir)).toHaveLength(1);
});

test("the oldest go once there are more than there is room for", async () => {
  const room = 10 * bytesOf(kept("event-10"));
  const { configDir, open } = await world(room);
  for (let index = 10; index < 40; index += 1) {
    await open().events.add([kept(`event-${index}`, NOW + index)]);
  }

  const left = await waiting(open());
  const sizes = await Promise.all(
    (await filesUnder(configDir)).map(async (file) => (await stat(file)).size),
  );
  expect(left.at(-1)).toBe("event-39");
  expect(left).not.toContain("event-10");
  expect(sizes.reduce((sum, size) => sum + size, 0)).toBeLessThanOrEqual(room);
});

test("a file that is not what was written is passed over", async () => {
  const { configDir, open } = await world();
  await open().events.add([kept("a")]);
  const [file] = await filesUnder(configDir);
  if (file === undefined) return panic("a file");
  await writeFile(file, `{"torn":\n${await readFile(file, "utf8")}`);

  expect(await waiting(open())).toEqual(["a"]);
  return undefined;
});

test("the device keeps its ID, and the vaults' keys, readable by the user alone", async () => {
  const { configDir, open } = await world();
  const key = parsePathKey("ab".repeat(32)) ?? panic("a key");
  const place = { server: SERVER, vault: "vault-1" };
  const device = await open().device();
  await open().writeKey(place, key);
  await open().events.add([kept("a")]);

  expect(await open().device()).toBe(device);
  expect(await open().readKey(place)).toBe(key);
  expect(await open().readKey({ ...place, vault: "vault-2" })).toBeUndefined();
  const modes = await Promise.all(
    (await filesUnder(configDir)).map(async (file) => (await stat(file)).mode & 0o777),
  );
  // Windows has no such modes.
  expect(process.platform === "win32" || modes.every((mode) => mode === 0o600)).toBe(true);
});

test("a disk that takes nothing keeps nothing, and fails nothing", async () => {
  const { configDir } = await world();
  const notAFolder = join(configDir, "file");
  await writeFile(notAFolder, "");
  const store = nodeDiagnosticStore(notAFolder, { now: () => NOW });

  await store.events.add([kept("a")]);
  await store.writeKey({ server: SERVER, vault: "v" }, parsePathKey("ab".repeat(32)) ?? panic("k"));

  expect(await waiting(store)).toEqual([]);
  expect(await store.readKey({ server: SERVER, vault: "v" })).toBeUndefined();
  expect(await store.device()).toMatch(/\w/);
});
