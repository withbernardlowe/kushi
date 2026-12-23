// What the CLI keeps for its Diagnostic Log (診斷紀錄, ADR 0019), in the
// user's config folder and never in the vault: the events until they are
// sent, this device's ID, and the vaults' keys for path tokens.
//
// Several commands may run at once, such as a `kushi sync --watch` and a
// `kushi sync`, and any may be killed at any moment. So there is no lock to
// be left behind, and no file two of them write to. What is recorded together
// becomes a file of its own, put in place by rename and never changed. To
// send, a command first takes the files, by giving each another name: of two
// that rename the same file, one finds it gone.
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isRecord } from "@kushi/core/lib/record/index.ts";
import { fromPromise, panic, tryCatch } from "@kushi/core/lib/result/index.ts";
import {
  BUFFER_BYTES,
  createMemoryEventBuffer,
  type DiagnosticId,
  diagnosticId,
  EVENT_AGE_MS,
  type EventBuffer,
  type KeptEvent,
  type OutboxOptions,
  overCapacity,
  parseDiagnosticEvent,
  parsePathKey,
  type PathKey,
} from "@kushi/core/sync/diagnostics/index.ts";
import { type Binding, readJson, writeJson } from "./store.ts";

export type DiagnosticStore = {
  /** What is recorded and not sent yet. It is read and removed from only inside `exclusively`. */
  readonly events: EventBuffer;
  /** Runs `run` with the events that no other command is sending. */
  readonly exclusively: OutboxOptions["exclusively"];
  /** This device's ID, the same for every command. */
  readonly device: () => Promise<DiagnosticId>;
  readonly readKey: (place: Binding) => Promise<PathKey | undefined>;
  readonly writeKey: (place: Binding, key: PathKey) => Promise<void>;
};

/** How long a command goes on sending what it took. */
const SEND_MOST_MS = 5 * 60_000;
/** Whoever took a file this long ago is gone: well over `SEND_MOST_MS`. */
const TAKEN_MOST_MS = 15 * 60_000;
/** The most files taken at once. The rest waits for the next time. */
const TAKE_MOST = 500;

/** What `going` gives; undefined when it fails. */
const quietly = async <T>(going: Promise<T>): Promise<T | undefined> => {
  const done = await fromPromise(going, () => undefined);
  return done._tag === "Ok" ? done.value : undefined;
};

/** A file of events, told by its name, so that clearing up reads none. */
type EventFile = {
  readonly name: string;
  /** When the newest event in it happened, and the size of it, as `overCapacity` weighs it. */
  readonly at: number;
  readonly bytes: number;
  readonly marker: false;
  /** `.jsonl`: whole. `.tmp`: being written, or left so by a command that was killed. */
  readonly whole: boolean;
  /** When a command took it to send. */
  readonly takenAt: number | undefined;
};

const NAME = /^((\d+)-(\d+)-[0-9a-f-]{36})\.(?:tmp|jsonl(?:\.(\d+))?)$/;

const parseName = (name: string): EventFile | undefined => {
  const [, , at, bytes, takenAt] = NAME.exec(name) ?? [];
  if (at === undefined || bytes === undefined) return undefined;
  return {
    name,
    at: Number(at),
    bytes: Number(bytes),
    marker: false,
    whole: !name.endsWith(".tmp"),
    takenAt: takenAt === undefined ? undefined : Number(takenAt),
  };
};

const parseLine = (line: string): KeptEvent | undefined => {
  const parsed = tryCatch(
    (): unknown => JSON.parse(line),
    () => undefined,
  );
  if (parsed._tag === "Err" || !isRecord(parsed.value)) return undefined;
  const { server } = { server: parsed.value["server"] };
  const event = parseDiagnosticEvent(parsed.value["event"]);
  return event === undefined || typeof server !== "string" ? undefined : { event, server };
};

const newId = (): DiagnosticId => diagnosticId(randomUUID()) ?? panic("A UUID is an ID.");

/** The store on disk, in a folder of its own under `configDir`. */
export const nodeDiagnosticStore = (
  configDir: string,
  {
    now,
    bytes: limit = BUFFER_BYTES,
  }: {
    /** The time of day, in milliseconds. */
    readonly now: () => number;
    /** The most it keeps of events, in bytes. */
    readonly bytes?: number;
  },
): DiagnosticStore => {
  const root = join(configDir, "diagnostics");
  const dir = join(root, "events");
  const deviceFile = join(root, "device.json");
  const keyFile = ({ server, vault }: Binding) =>
    join(root, "keys", `${encodeURIComponent(server)} ${encodeURIComponent(vault)}.json`);

  const remove = (name: string) => quietly(unlink(join(dir, name)));

  /** The files there are, once those too old, and those there is no room for, are gone. */
  const cleared = async (): Promise<readonly EventFile[]> => {
    const files = ((await quietly(readdir(dir))) ?? []).flatMap((name) => parseName(name) ?? []);
    const old = files.filter((file) => file.at < now() - EVENT_AGE_MS);
    const recent = files.filter((file) => !old.includes(file));
    const gone = new Set([...old, ...overCapacity(recent, limit)]);
    for (const { name } of gone) await remove(name);
    return files.filter((file) => !gone.has(file));
  };

  /** Puts `kept` in a file of its own; false when the disk does not take it. */
  const write = async (kept: readonly KeptEvent[]): Promise<boolean> => {
    const text = kept.map((each) => `${JSON.stringify(each)}\n`).join("");
    const at = Math.max(...kept.map(({ event }) => event.at));
    const name = `${Math.max(0, Math.round(at))}-${Buffer.byteLength(text)}-${randomUUID()}`;
    const written = await fromPromise(
      async () => {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await writeFile(join(dir, `${name}.tmp`), text, { mode: 0o600 });
        await rename(join(dir, `${name}.tmp`), join(dir, `${name}.jsonl`));
      },
      () => undefined,
    );
    if (written._tag === "Err") await remove(`${name}.tmp`);
    return written._tag === "Ok";
  };

  /** What this command took to send, while it does. */
  type Taken = {
    readonly until: number;
    readonly events: EventBuffer;
    /** The events left of each file, by ID, under the name it was taken as. */
    readonly files: Map<
      string,
      { readonly before: string; readonly size: number; readonly left: Map<string, KeptEvent> }
    >;
  };
  let taken: Taken | undefined;

  const take = async (): Promise<Taken> => {
    const at = now();
    const took: Taken = {
      until: at + SEND_MOST_MS,
      events: createMemoryEventBuffer({ now, bytes: Infinity }),
      files: new Map(),
    };
    const free = (await cleared())
      .filter(
        ({ whole, takenAt }) =>
          whole && (takenAt === undefined || Math.abs(at - takenAt) > TAKEN_MOST_MS),
      )
      .toSorted((a, b) => a.at - b.at)
      .slice(0, TAKE_MOST);
    for (const { name } of free) {
      const before = name.replace(/\.\d+$/, "");
      const mine = `${before}.${at}`;
      const renamed = await fromPromise(rename(join(dir, name), join(dir, mine)), () => undefined);
      // Another command took it first.
      if (renamed._tag === "Err") continue;
      const text = (await quietly(readFile(join(dir, mine), "utf8"))) ?? "";
      const events = text.split("\n").flatMap((line) => parseLine(line) ?? []);
      await took.events.add(events);
      took.files.set(mine, {
        before,
        size: events.length,
        left: new Map(events.map((each) => [each.event.id, each])),
      });
    }
    return took;
  };

  /** Gives back what was not sent. */
  const giveBack = async ({ files }: Taken): Promise<void> => {
    for (const [name, { before, size, left }] of files) {
      if (left.size === size && size > 0) {
        await quietly(rename(join(dir, name), join(dir, before)));
      } else if (left.size === 0 || (await write([...left.values()]))) {
        await remove(name);
      }
    }
  };

  return {
    events: {
      add: async (kept) => {
        if (kept.length === 0) return;
        await write(kept);
        await cleared();
      },
      read: async (server, most, after) =>
        taken === undefined || now() > taken.until ? [] : taken.events.read(server, most, after),
      remove: async (kept) => {
        if (taken === undefined) return;
        await taken.events.remove(kept);
        for (const [name, { left }] of taken.files) {
          for (const { event } of kept) left.delete(event.id);
          if (left.size > 0) continue;
          // At once: a command killed after this does not leave it to be sent again.
          await remove(name);
          taken.files.delete(name);
        }
      },
    },
    exclusively: async (run) => {
      const took = await take();
      taken = took;
      try {
        return await run();
      } finally {
        taken = undefined;
        await giveBack(took);
      }
    },
    device: async () => {
      const read = await readJson(deviceFile);
      const known =
        read._tag === "Ok" && isRecord(read.value) ? diagnosticId(read.value["device"]) : undefined;
      if (known !== undefined) return known;
      // Of two first commands at once, the later one's is kept.
      const device = newId();
      await writeJson(deviceFile, { device });
      return device;
    },
    readKey: async (place) => {
      const read = await readJson(keyFile(place));
      return read._tag === "Ok" && isRecord(read.value)
        ? parsePathKey(read.value["key"])
        : undefined;
    },
    writeKey: async (place, key) => {
      await writeJson(keyFile(place), { key });
    },
  };
};
