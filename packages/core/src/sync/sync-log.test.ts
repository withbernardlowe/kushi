// What the Diagnostic Log (診斷紀錄) is told of a sync, over a folder and a
// vault in memory, by a clock the test moves; and that a sync told of does
// exactly what one that is not does.
import * as fc from "fast-check";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createManualClock } from "../core/saving/manual-clock.ts";
import { notePath } from "../core/vault/vault-contract.ts";
import { err, ok, panic, type Result } from "../lib/result/index.ts";
import { encodeUtf8 } from "../lib/utf8/index.ts";
import {
  createMemoryRecorder,
  createRecorder,
  type DiagnosticEvent,
  diagnosticId,
} from "./diagnostics/index.ts";
import type { LocalFolder } from "./local-folder.ts";
import { LocalFolderFailed } from "./local-folder.ts";
import { EMPTY_LOCAL_SYNC_STATE } from "./local-state.ts";
import { createMemoryLocalFolder } from "./memory-local-folder.ts";
import { type MirrorError, syncMirror } from "./mirror.ts";
import { ServerFailed, ServerUnreachable, type ServerVault, Unauthenticated } from "./protocol.ts";
import { receiveChanges } from "./receive-changes.ts";
import {
  deleteHere,
  deleteThere,
  fullSync,
  onServer,
  syncedWorld,
  unwrap,
  type World,
  writeHere,
  writeThere,
} from "./single-file-testing.ts";
import {
  createSyncLog,
  noSyncRun,
  type SyncLog,
  type SyncRun,
  type SyncTrigger,
} from "./sync-log.ts";
import { type NeedsFullSync, syncFiles } from "./sync-files.ts";

const AT = new Date(2026, 11, 10, 9, 5);

/** A log in memory, and the clock it goes by. */
const newLog = () => {
  const clock = createManualClock(new Date(0));
  /** Time slept through: it passes, and no timer runs until it is over. */
  let slept = 0;
  const elapsed = () => clock.now().getTime() + slept;
  const recorder = createMemoryRecorder({ clock: { now: elapsed, elapsed } });
  const log = createSyncLog({ recorder, elapsed, after: clock.after });
  return {
    log,
    advance: clock.advance,
    sleep: (ms: number) => {
      slept += ms;
    },
    events: recorder.events,
    tags: () => recorder.events.map((event) => event._tag),
    of: (tag: DiagnosticEvent["_tag"]) => recorder.events.filter((event) => event._tag === tag),
  };
};

type Sides = { readonly local?: LocalFolder; readonly remote?: ServerVault };

/** Syncs `world` in full, told of in `log`. */
const full = (
  world: World,
  log: SyncLog,
  { local = world.local, remote = world.remote }: Sides = {},
  triggers: readonly SyncTrigger[] = ["open"],
) => {
  const run = log.start(triggers);
  run.begin({ scope: "full", triggers: [] });
  return run.until(
    syncMirror({
      local,
      remote,
      ...world.state,
      now: () => AT,
      run,
      limits: { attachment: 100, note: 50, unhashedUpload: 100 },
    }),
  );
};

/** Sends the files at `paths` by themselves, told of in `log`. */
const alone = async (world: World, log: SyncLog, paths: readonly string[], sides: Sides = {}) => {
  const run = log.start(["save"]);
  run.begin({ scope: "files", triggers: [] });
  const { local, remote, state, known } = world;
  const synced = await syncFiles({
    local,
    remote,
    ...sides,
    state,
    known,
    paths: paths.map(notePath),
    deleted: new Map(),
    run,
  });
  run.end(synced.rest);
  return synced;
};

/** `side`, which `pass` is called for each time it is listed. */
const slowToList = <Side extends { readonly list: () => Promise<unknown> }>(
  side: Side,
  pass: () => void,
): Side => ({
  ...side,
  list: () => {
    pass();
    return side.list();
  },
});

/** `remote`, which `pass` is called for each time it is written to. */
const slowToWrite = (remote: ServerVault, pass: () => void): ServerVault => ({
  ...remote,
  write: (...args) => {
    pass();
    return remote.write(...args);
  },
});

describe("a full sync (完整同步)", () => {
  test("is told of as it starts and as it ends, with what it did and how long each step took", async () => {
    const world = await syncedWorld({ "a.md": "甲", "b.md": "乙", "c.md": "丙" });
    await writeHere(world.local, "a.md", "甲改");
    await writeThere(world.remote, "b.md", "乙改了");
    const { log, advance, events } = newLog();
    const remote = slowToWrite(
      slowToList(world.remote, () => advance(200)),
      () => advance(40),
    );
    const local = slowToList(world.local, () => advance(30));

    await full(world, log, { local, remote }, ["push", "save"]);

    expect(events).toMatchObject([
      { _tag: "SyncStarted", scope: "full", triggers: ["save", "push"], agoMs: 230 },
      {
        _tag: "Sync",
        scope: "full",
        triggers: ["save", "push"],
        outcome: "ok",
        durationMs: 500,
        steps: { listServer: 200, listFolder: 30, transfer: 40, folders: 230 },
        files: 3,
        differing: 2,
        done: 2,
        uploaded: 1,
        uploadedBytes: 6,
        downloaded: 1,
        downloadedBytes: 9,
        conflictCopies: 0,
        unsynced: 0,
      },
    ]);
    expect(events[0]?.operation).toBe(events[1]?.operation);
  });

  test("tells of conflict copies, and of a file newly left unsynced once", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    await writeHere(world.local, "a.md", "這裡");
    await writeThere(world.remote, "a.md", "那裡");
    await writeHere(world.local, "太大.md", "x".repeat(60));
    const { log, of, tags } = newLog();

    const report = unwrap(await full(world, log));

    expect(of("Sync")).toMatchObject([{ conflictCopies: 1, unsynced: 1, outcome: "ok" }]);
    expect(of("SyncFile")).toMatchObject([
      { action: "leave", reason: "TooLarge", path: { kind: "file", path: "太大.md" } },
    ]);

    // Left again as it was, it is nothing new.
    const before = tags().length;
    await full({ ...world, state: { ...world.state, ...report } }, log);
    log.flush();
    expect(tags().slice(before)).toEqual(["IdleSyncs"]);
  });

  test("that fails is told of with why, where, and what it had done until then", async () => {
    const world = await syncedWorld({ "a.md": "甲", "b.md": "乙" });
    await writeHere(world.local, "a.md", "甲改");
    await writeHere(world.local, "b.md", "乙改");
    const { log, events } = newLog();
    const remote: ServerVault = {
      ...world.remote,
      write: async (path, ...rest) =>
        path === "b.md" ? err(new ServerUnreachable("gone")) : world.remote.write(path, ...rest),
    };

    await full(world, log, { remote }, ["retry"]);

    expect(events).toMatchObject([
      { _tag: "SyncStarted", triggers: ["retry"] },
      {
        _tag: "SyncFile",
        action: "upload",
        path: { path: "b.md", size: 6 },
        error: "ServerUnreachable",
      },
      { _tag: "Sync", outcome: "failed", error: "ServerUnreachable", uploaded: 1, done: 1 },
    ]);
  });

  test("that cannot even list is told of too", async () => {
    const world = await syncedWorld({});
    const { log, events } = newLog();
    const remote: ServerVault = { ...world.remote, list: async () => err(new ServerFailed(503)) };
    await full(world, log, { remote });
    expect(events).toMatchObject([
      { _tag: "SyncStarted" },
      { _tag: "Sync", outcome: "failed", error: "ServerFailed", status: 503 },
    ]);
  });

  test("ended by a defect is told of, and the defect goes on", async () => {
    const world = await syncedWorld({});
    const { log, of } = newLog();
    const broken = { ...world.remote, list: () => Promise.reject(new RangeError("甲")) };
    await expect(full(world, log, { remote: broken })).rejects.toThrow(RangeError);
    expect(of("Sync")).toMatchObject([{ outcome: "crashed" }]);
  });

  test("tells how long it waited for its turn, and how many hashes were known", async () => {
    const world = await syncedWorld({ "a.md": "甲", "b.md": "乙" });
    await writeHere(world.local, "a.md", "甲改");
    const { log, advance, events, of } = newLog();
    const local = { ...world.local, lastListing: () => ({ files: 2, hashed: 1 }) };

    const run = log.start(["save"]);
    run.step("lock");
    advance(1_500);
    // Which kind of sync it is is known only once its turn comes.
    expect(events).toMatchObject([{ _tag: "SyncStarted", triggers: ["save"], agoMs: 1_000 }]);
    expect(events[0]).not.toHaveProperty("scope");
    run.begin({ scope: "full", triggers: ["push"], fullSyncReason: "manyChanges" });
    const { remote, state } = world;
    await run.until(syncMirror({ local, remote, ...state, now: () => AT, run }));

    expect(of("SyncStarted")).toHaveLength(1);
    expect(of("Sync")).toMatchObject([
      {
        triggers: ["save", "push"],
        fullSyncReason: "manyChanges",
        steps: { lock: 1_500 },
        hashCacheHits: 1,
      },
    ]);
  });
});

describe("a single-file sync (單檔同步)", () => {
  test("is told of in the same form", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    await writeHere(world.local, "a.md", "甲改");
    const { log, events } = newLog();
    await alone(world, log, ["a.md"]);
    expect(events).toMatchObject([
      {
        _tag: "Sync",
        scope: "files",
        triggers: ["save"],
        outcome: "ok",
        differing: 1,
        done: 1,
        uploaded: 1,
        uploadedBytes: 6,
      },
    ]);
  });

  test("tells why a full one is needed, and of which file", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    await writeHere(world.local, "新/b.md", "乙");
    const { log, events } = newLog();
    await alone(world, log, ["新/b.md"]);
    expect(events).toMatchObject([
      {
        _tag: "Sync",
        outcome: "needsFullSync",
        fullSyncReason: "newFolder",
        path: { path: "新/b.md" },
      },
    ]);
  });

  test("receiving is told of too", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    await writeThere(world.remote, "a.md", "甲改");
    const { log, events } = newLog();
    const { local, remote, state } = world;
    const changes = unwrap(await remote.changesSince(state.cursor ?? ""));
    const run = log.start(["push"]);
    run.begin({ scope: "received", triggers: [] });
    const known = new Map(world.known);
    run.end((await receiveChanges({ local, remote, state, known, changes, run })).rest);
    expect(events).toMatchObject([
      {
        _tag: "Sync",
        scope: "received",
        outcome: "ok",
        downloaded: 1,
        downloadedBytes: 6,
        done: 1,
      },
    ]);
  });
});

describe("one file", () => {
  test("is told of by itself only when it failed or took very long", async () => {
    const world = await syncedWorld({ "a.md": "甲", "b.md": "乙", "c.md": "丙" });
    for (const name of ["a.md", "b.md", "c.md"]) await writeHere(world.local, name, "改");
    const { log, advance, of } = newLog();
    const remote: ServerVault = {
      ...world.remote,
      write: async (path, ...rest) => {
        advance(path === "b.md" ? 6_000 : 900);
        return path === "c.md" ? err(new ServerFailed(502)) : world.remote.write(path, ...rest);
      },
    };

    await full(world, log, { remote });

    expect(of("SyncFile")).toMatchObject([
      { action: "upload", path: { path: "b.md" }, durationMs: 6_000 },
      { action: "upload", path: { path: "c.md" }, error: "ServerFailed", status: 502 },
    ]);
    expect(of("SyncFile")[0]).not.toHaveProperty("error");
    expect(of("Sync")).toMatchObject([{ outcome: "ok", uploaded: 2, unsynced: 1 }]);
  });
});

describe("a sync that gets no further (卡住)", () => {
  /** A full sync of two files, whose write of b.md answers only on `letGo`. */
  const stuck = async () => {
    const world = await syncedWorld({ "a.md": "甲", "b.md": "乙" });
    await writeHere(world.local, "a.md", "甲改");
    await writeHere(world.local, "b.md", "乙改");
    const { promise: held, resolve: letGo } = Promise.withResolvers<void>();
    const { promise: reached, resolve: reach } = Promise.withResolvers<void>();
    const remote: ServerVault = {
      ...world.remote,
      write: async (path, ...rest) => {
        if (path === "b.md") {
          reach();
          await held;
        }
        return world.remote.write(path, ...rest);
      },
    };
    const told = newLog();
    const syncing = full(world, told.log, { remote });
    await reached;
    return { ...told, syncing, letGo };
  };

  test("is told of after 30 seconds, with where it stands, and again once it goes on", async () => {
    const { advance, of, syncing, letGo } = await stuck();
    advance(29_000);
    expect(of("SyncStalled")).toEqual([]);
    advance(1_000);
    expect(of("SyncStalled")).toMatchObject([
      { scope: "full", step: "transfer", waitedMs: 30_000, differing: 2, done: 1 },
    ]);
    advance(60_000);
    expect(of("SyncStalled")).toHaveLength(1);
    expect(of("SyncResumed")).toEqual([]);

    letGo();
    await syncing;
    expect(of("SyncResumed")).toMatchObject([{ step: "transfer", waitedMs: 90_000 }]);
    expect(of("Sync")).toMatchObject([{ outcome: "ok", uploaded: 2 }]);
  });

  test("is not one the computer slept through, or whose tab was held back", async () => {
    const { advance, sleep, of, syncing, letGo } = await stuck();
    advance(10_000);
    sleep(8 * 3_600_000);
    advance(10_000);
    expect(of("SyncStalled")).toEqual([]);
    letGo();
    await syncing;
    expect(of("SyncResumed")).toEqual([]);
    expect(of("Sync")).toMatchObject([{ outcome: "ok", pausedMs: 8 * 3_600_000 }]);
  });

  test("tells how long was slept through though it ends right after", async () => {
    const { advance, sleep, of, syncing, letGo } = await stuck();
    advance(10_000);
    sleep(8 * 3_600_000);
    letGo();
    await syncing;
    // But for the five seconds at most between two looks at how it goes.
    expect(of("Sync")).toMatchObject([
      { outcome: "ok", durationMs: 8 * 3_600_000 + 10_000, pausedMs: 8 * 3_600_000 - 5_000 },
    ]);
  });

  test("is not one whose listing of the folder still reads files", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    const { promise: held, resolve: letGo } = Promise.withResolvers<void>();
    const { promise: reached, resolve: reach } = Promise.withResolvers<void>();
    let read = 0;
    const local: LocalFolder = {
      ...world.local,
      listingProgress: () => read,
      list: async () => {
        reach();
        await held;
        return world.local.list();
      },
    };
    const { log, advance, of } = newLog();
    const syncing = full(world, log, { local });
    await reached;
    for (let ms = 0; ms < 120_000; ms += 10_000) {
      read += 1;
      advance(10_000);
    }
    expect(of("SyncStalled")).toEqual([]);
    // It reads no more.
    advance(35_000);
    expect(of("SyncStalled")).toMatchObject([{ step: "listFolder" }]);
    read += 1;
    advance(5_000);
    expect(of("SyncResumed")).toHaveLength(1);
    letGo();
    await syncing;
  });

  test("still is one when it gets no further after the sleep", async () => {
    const { advance, sleep, of, syncing, letGo } = await stuck();
    sleep(3_600_000);
    advance(35_000);
    expect(of("SyncStalled")).toHaveLength(1);
    letGo();
    await syncing;
  });

  test("is not one that is slow but gets on", async () => {
    const names = Array.from({ length: 5 }, (_, i) => `${i}.md`);
    const world = await syncedWorld(Object.fromEntries(names.map((name) => [name, "甲"])));
    for (const name of names) await writeHere(world.local, name, "改");
    const { log, advance, of } = newLog();
    await full(world, log, { remote: slowToWrite(world.remote, () => advance(20_000)) });
    expect(of("Sync")).toMatchObject([{ durationMs: 100_000 }]);
    expect(of("SyncStalled")).toEqual([]);
  });

  test("leaves no timer once it ended", async () => {
    const { advance, tags, syncing, letGo } = await stuck();
    letGo();
    await syncing;
    const before = tags();
    advance(3_600_000);
    expect(tags()).toEqual(before);
  });
});

describe("a sync waiting for another of the same folder here", () => {
  /** A full sync that has its turn, and one of what the server pushed, waiting for it. */
  const waiting = () => {
    const told = newLog();
    const own = told.log.start(["save"]);
    own.step("lock");
    own.begin({ scope: "full", triggers: [] });
    own.step("transfer");
    own.found(9);
    const echo = told.log.start(["push"]);
    echo.step("lock");
    return { ...told, own, echo };
  };

  test("is not stalled while that one gets on, and with nothing to do is one of many", () => {
    const { log, own, echo, advance, tags, events } = waiting();
    for (let done = 0; done < 9; done += 1) {
      advance(20_000);
      own.fileDone();
    }
    own.end(ok(undefined));
    advance(300);
    echo.begin({ scope: "received", triggers: ["push"] });
    echo.end(ok(undefined));
    log.flush();
    expect(tags()).toEqual(["SyncStarted", "Sync", "IdleSyncs"]);
    // The wait is that sync's time, not its own.
    expect(events[2]).toMatchObject({ scope: "received", times: 1, longestMs: 300, totalMs: 300 });
  });

  test("leaves it to that one to tell when it stalls", () => {
    const { advance, of } = waiting();
    advance(60_000);
    expect(of("SyncStalled")).toMatchObject([{ scope: "full", step: "transfer" }]);
  });

  test("is stalled once it waits for another tab for 30 seconds after", () => {
    const { own, echo, advance, of } = waiting();
    advance(23_000);
    own.end(ok(undefined));
    advance(29_000);
    expect(of("SyncStalled")).toEqual([]);
    advance(5_000);
    expect(of("SyncStalled")).toMatchObject([{ step: "lock" }]);
    echo.drop();
  });
});

describe("syncs with nothing to do", () => {
  test("are told of as one, with how many, the longest and the total", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    const { log, advance, events, tags } = newLog();
    for (const ms of [10, 300, 20]) {
      await full(world, log, { local: slowToList(world.local, () => advance(ms)) }, [
        ms === 20 ? "push" : "retry",
      ]);
    }
    expect(events).toEqual([]);

    await writeHere(world.local, "a.md", "甲改");
    await full(world, log);

    expect(tags()).toEqual(["SyncStarted", "IdleSyncs", "Sync"]);
    expect(events[1]).toMatchObject({
      scope: "full",
      triggers: ["push", "retry"],
      times: 3,
      // Both listings of the folder in each.
      longestMs: 600,
      totalMs: 660,
    });
  });

  test("are told of after a while though nothing else happens", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    const { log, advance, tags } = newLog();
    await full(world, log);
    advance(10 * 60_000);
    expect(tags()).toEqual(["IdleSyncs"]);
  });

  test("but one that took over a second is told of by itself, with its steps", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    const { log, advance, events } = newLog();
    await full(world, log, { remote: slowToList(world.remote, () => advance(700)) });
    expect(events).toMatchObject([
      { _tag: "SyncStarted", agoMs: 1_000 },
      { _tag: "Sync", outcome: "ok", steps: { listServer: 700, folders: 700 } },
    ]);
  });

  test("but one slept through is told of by itself, with how long", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    const { log, sleep, of } = newLog();
    let slept = false;
    const remote = slowToList(world.remote, () => {
      if (!slept) sleep(3_600_000);
      slept = true;
    });
    await full(world, log, { remote });
    log.flush();
    expect(of("IdleSyncs")).toEqual([]);
    expect(of("Sync")).toMatchObject([{ durationMs: 3_600_000, pausedMs: 3_600_000 - 5_000 }]);
  });

  test("a sync dropped after its start was told of has an end", () => {
    const { log, advance, of } = newLog();
    const late = () => {
      const run = log.start(["push"]);
      run.step("lock");
      advance(1_500);
      return run;
    };
    late().drop();
    late().drop(err({ _tag: "NeedsFullSync", reason: "manyChanges" } as const));
    late().drop(err(new LocalFolderFailed("a.md", "broken")));
    expect(of("SyncStarted")).toHaveLength(3);
    expect(of("Sync")).toMatchObject([
      { outcome: "dropped", steps: { lock: 1_500 } },
      { outcome: "needsFullSync", fullSyncReason: "manyChanges" },
      { outcome: "failed", error: "LocalFolderFailed" },
    ]);
  });

  test("a sync dropped is not told of", () => {
    const { log, advance, events } = newLog();
    const run = log.start(["push"]);
    run.step("lock");
    run.drop();
    advance(60_000);
    log.flush();
    expect(events).toEqual([]);
  });
});

describe("a look at the folder", () => {
  test("is told of only when it found a change or took over a second", () => {
    const { log, events } = newLog();
    log.looked("look", 900, false);
    log.looked("look", 20, true);
    log.looked("return", 1_001, false);
    expect(events).toMatchObject([
      { _tag: "FolderLook", trigger: "look", changed: true, durationMs: 20 },
      { _tag: "FolderLook", trigger: "return", changed: false, durationMs: 1_001 },
    ]);
  });
});

// A sync told of does what one that is not does ------------------------------

const PATHS = ["a.md", "b.md", "工作/c.md", "工作/d.png", "新/e.md"] as const;
type Edit = {
  readonly side: "here" | "there";
  readonly type: "write" | "delete";
  readonly path: (typeof PATHS)[number];
  readonly text: string;
};
const editArb: fc.Arbitrary<Edit> = fc.record({
  side: fc.constantFrom("here" as const, "there" as const),
  type: fc.constantFrom("write" as const, "write" as const, "delete" as const),
  path: fc.constantFrom(...PATHS),
  // Past the note's limit now and then.
  text: fc.oneof(fc.string({ maxLength: 5 }), fc.constant("x".repeat(60))),
});
/** Which call of the sync, counted from 0, fails, and how. */
const failureArb = fc.option(
  fc.record({
    at: fc.nat({ max: 25 }),
    how: fc.constantFrom("failed" as const, "unreachable" as const, "signedOut" as const),
  }),
  { nil: undefined },
);
type Failure = { readonly at: number; readonly how: "failed" | "unreachable" | "signedOut" };

const applyEdit = async (world: World, { side, type, path, text }: Edit): Promise<void> => {
  if (type === "write") {
    if (side === "here") await writeHere(world.local, path, text);
    else await writeThere(world.remote, path, text);
    return;
  }
  const exists =
    side === "here"
      ? world.local.hashOf(notePath(path)) !== undefined
      : (await world.remote.read(notePath(path)))._tag === "Ok";
  if (!exists) return;
  if (side === "here") await deleteHere(world.local, path);
  else await deleteThere(world.remote, path);
};

/**
 * Both sides of `world`, writing down in `trace` each call as it is made and
 * as it is answered, and failing the one `failure` says.
 */
const traced = (world: World, failure: Failure | undefined, trace: string[]) => {
  let calls = 0;
  const watch = <Side extends object>(side: Side, named: string): Side => {
    const watched = Object.entries(side).map(
      ([name, call]: [string, unknown]): [string, unknown] => {
        if (typeof call !== "function" || name === "hashOf" || name === "files")
          return [name, call];
        return [
          name,
          async (...args: unknown[]): Promise<unknown> => {
            const at = calls;
            calls += 1;
            trace.push(`${named}.${name} ${JSON.stringify(args)}`);
            const fails = failure?.at === at;
            const answer: unknown = fails
              ? err(
                  named === "local"
                    ? new LocalFolderFailed("a.md", "broken")
                    : failure.how === "failed"
                      ? new ServerFailed(500)
                      : failure.how === "unreachable"
                        ? new ServerUnreachable("gone")
                        : new Unauthenticated(),
                )
              : await Reflect.apply(call, side, args);
            trace.push(`${named}.${name} answered`);
            return answer;
          },
        ];
      },
    );
    return { ...side, ...Object.fromEntries(watched) };
  };
  return { local: watch(world.local, "local"), remote: watch(world.remote, "remote") };
};

/** Everything a sync leaves behind, and everything it did on the way. */
const outcomeOf = async (
  edits: readonly Edit[],
  failure: Failure | undefined,
  scope: "full" | "files" | "received",
  run: SyncRun,
) => {
  const world = await syncedWorld({
    "a.md": "甲",
    "b.md": "乙",
    "工作/c.md": "丙",
    "工作/d.png": "丁",
  });
  for (const edit of edits) await applyEdit(world, edit);
  const trace: string[] = [];
  const { local, remote } = traced(world, failure, trace);
  const { state } = world;
  const known = new Map(world.known);
  const limits = { attachment: 100, note: 50, unhashedUpload: 100 };
  const sync = async (): Promise<{
    readonly result: unknown;
    readonly rest: Result<unknown, MirrorError | NeedsFullSync>;
  }> => {
    if (scope === "full") {
      const progress: unknown[] = [];
      const rest = await syncMirror({
        local,
        remote,
        ...state,
        now: () => AT,
        limits,
        run,
        onProgress: (...at) => progress.push(at),
      });
      return { result: [rest, progress], rest };
    }
    if (scope === "files") {
      const paths = edits.flatMap(({ side, path }) => (side === "here" ? [notePath(path)] : []));
      const deleted = new Map(paths.map((path) => [path, notePath(`.trash/${path}`)]));
      const synced = await syncFiles({ local, remote, state, known, paths, deleted, limits, run });
      return { result: synced, rest: synced.rest };
    }
    const changes = unwrap(await world.remote.changesSince(state.cursor ?? ""));
    const received = await receiveChanges({ local, remote, state, known, changes, run });
    return { result: received, rest: received.rest };
  };
  run.begin({ scope, triggers: ["save"] });
  const { result, rest } = await sync();
  run.end(rest);
  return {
    result,
    trace,
    known: [...known],
    here: world.local.files(),
    there: await onServer(world.remote),
    // The activity log (活動紀錄).
    activity: unwrap(await world.remote.activity()),
  };
};

describe("a sync that is told of", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  test.each(["full", "files", "received"] as const)(
    "makes the same calls in the same order and leaves the same as one that is not (%s)",
    async (scope) => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(editArb, { maxLength: 6 }),
          failureArb,
          async (edits, failure) => {
            // A report's ID is of the time and a random number: the same for both.
            vi.useFakeTimers({ toFake: ["Date"], now: AT });
            vi.spyOn(Math, "random").mockReturnValue(0.5);
            const { log, events } = newLog();
            const told = await outcomeOf(edits, failure, scope, log.start(["save"]));
            log.flush();
            expect(events.length).toBeGreaterThan(0);
            expect(told).toEqual(await outcomeOf(edits, failure, scope, noSyncRun));
          },
        ),
        { numRuns: 150 },
      );
    },
  );

  test("does so though what is recorded cannot be kept", async () => {
    const edits: Edit[] = [{ side: "here", type: "write", path: "a.md", text: "改" }];
    const recorder = createRecorder({
      clock: { now: () => 0, elapsed: () => 0 },
      newId: () => diagnosticId("an-id") ?? panic("not an ID"),
      origin: () => ({ source: "app", environment: "development" }),
      write: () => panic("the store is broken"),
    });
    const log = createSyncLog({ recorder, elapsed: () => 0, after: () => () => undefined });
    expect(await outcomeOf(edits, undefined, "full", log.start())).toEqual(
      await outcomeOf(edits, undefined, "full", noSyncRun),
    );
  });

  test("hands on the very promises the server gave", async () => {
    const { log } = newLog();
    const { remote } = await syncedWorld({});
    const answer = remote.list();
    const watched = log.start().server({ ...remote, list: () => answer });
    expect(watched.list()).toBe(answer);
  });
});

describe("the first sync of a vault", () => {
  test("counts all it fetched", async () => {
    const { remote } = await syncedWorld({ "a.md": "甲", "b.md": "乙" });
    const world = {
      local: createMemoryLocalFolder({}),
      remote,
      state: EMPTY_LOCAL_SYNC_STATE,
      known: new Map(),
    };
    const { log, of } = newLog();
    await full(world, log);
    expect(of("Sync")).toMatchObject([
      { downloaded: 2, downloadedBytes: encodeUtf8("甲乙").byteLength, files: 2, done: 2 },
    ]);
    expect((await fullSync(world)).state.base.files).toHaveProperty("a.md");
  });
});
