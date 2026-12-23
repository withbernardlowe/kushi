import * as fc from "fast-check";
import { afterEach, describe, expect, test, vi } from "vitest";
import { err, match, panic, unreachable } from "../lib/result/index.ts";
import { decodeUtf8, encodeUtf8 } from "../lib/utf8/index.ts";
import { AlreadyExists, isWithin, type NotePath, parseNotePath } from "../core/vault/index.ts";
import { CannotHoldName } from "./local-folder.ts";
import { createMemoryLocalFolder, type MemoryLocalFolder } from "./memory-local-folder.ts";
import { createMemoryServerVault } from "./memory-server.ts";
import {
  EMPTY_MIRROR_BASE,
  type MirrorBase,
  type MirrorOptions,
  type MirrorReport,
  settleSent,
  syncMirror,
} from "./mirror.ts";
import { ServerFailed, type ServerVault, ServerUnreachable, Unauthenticated } from "./protocol.ts";
import { noSentChanges } from "./sent-changes.ts";
import { localStateText, parseLocalSyncState } from "./local-state.ts";

const path = (raw: string): NotePath =>
  match(parseNotePath(raw), { Ok: ({ value }) => value, Err: () => panic(`bad path ${raw}`) });

const text = (bytes: Uint8Array): string =>
  match(decodeUtf8(bytes), { Ok: ({ value }) => value, Err: () => panic("not UTF-8") });

/** Every file on the server, its text by path. */
const serverFiles = async (server: ServerVault): Promise<Record<string, string>> => {
  const listing = await server.list();
  if (listing._tag === "Err") return panic("list failed", listing.error);
  const files: Record<string, string> = {};
  for (const entry of listing.value.entries) {
    if (entry.kind !== "file") continue;
    const read = await server.read(entry.path);
    if (read._tag === "Err") return panic("read failed", read.error);
    files[entry.path] = text(read.value.content);
  }
  return files;
};

/** The version of the file at `raw` on the server, undefined when there is none. */
const versionOn = async (server: ServerVault, raw: string): Promise<string | undefined> => {
  const listed = await server.list();
  if (listed._tag === "Err") return panic("list failed", listed.error);
  const entry = listed.value.entries.find((e) => e.path === raw);
  return entry?.kind === "file" ? entry.version : undefined;
};

/** Writes `content` over the file at `raw` on the server, as another device would. */
const writeOnServer = async (server: ServerVault, raw: string, content: string) => {
  const version = await versionOn(server, raw);
  if (version === undefined) await server.create(path(raw), encodeUtf8(content));
  else await server.write(path(raw), encodeUtf8(content), version);
};

const AT = new Date(2026, 11, 10, 9, 5);

const sync = async (
  local: MemoryLocalFolder,
  remote: ServerVault,
  base: MirrorBase,
  options: Partial<MirrorOptions> = {},
): Promise<MirrorReport> =>
  match(await syncMirror({ local, remote, base, now: () => AT, ...options }), {
    Ok: ({ value }) => value,
    Err: ({ error }) => panic("sync failed", error),
  });

describe("a full mirror between a local folder and a vault on a server", () => {
  test("a file changed on both sides keeps the server's version, the local one goes to a conflict copy", async () => {
    const remote = createMemoryServerVault({ files: { "散步.md": "v0" } });
    const local = createMemoryLocalFolder({});
    const { base } = await sync(local, remote, EMPTY_MIRROR_BASE);

    await local.write(path("散步.md"), encodeUtf8("mine"), base.files["散步.md"]);
    await writeOnServer(remote, "散步.md", "theirs");

    const report = await sync(local, remote, base);

    const expected = { "散步.md": "theirs", "散步（Kushi 衝突 12-10 09.05）.md": "mine" };
    expect(local.files()).toEqual(expected);
    expect(await serverFiles(remote)).toEqual(expected);
    expect(report.conflictCopies).toEqual(["散步（Kushi 衝突 12-10 09.05）.md"]);
  });

  test("gives each file's modification time as the server has it, for downloads, uploads and moves", async () => {
    let time = 1000;
    const remote = createMemoryServerVault({ files: { "a.md": "甲" } }, { now: () => time });
    const local = createMemoryLocalFolder({});
    const first = await sync(local, remote, EMPTY_MIRROR_BASE);
    expect(first.modifiedAt).toEqual({ "a.md": 1000 });

    time = 2000;
    await local.rename(path("a.md"), path("新/a.md"), first.base.files["a.md"]);
    await local.write(path("b.md"), encodeUtf8("乙"), undefined);
    const second = await sync(local, remote, first.base);

    expect(second.modifiedAt).toEqual({ "b.md": 2000, "新/a.md": 1000 });
  });

  test("the conflict copy is logged on the server as one, of the file both sides changed", async () => {
    const remote = createMemoryServerVault({ files: { "散步.md": "v0" } });
    const local = createMemoryLocalFolder({});
    const { base } = await sync(local, remote, EMPTY_MIRROR_BASE);
    await local.write(path("散步.md"), encodeUtf8("mine"), base.files["散步.md"]);
    await writeOnServer(remote, "散步.md", "theirs");

    await sync(local, remote, base);

    const problems = await remote.activity({ problems: true });
    expect(
      problems._tag === "Ok" ? problems.value.entries.map((entry) => entry.event) : [],
    ).toEqual([
      { type: "conflictCopy", path: "散步（Kushi 衝突 12-10 09.05）.md", from: "散步.md" },
    ]);
  });

  test("a conflict copy the server did not take at first is still logged as one when it goes later", async () => {
    const memory = createMemoryServerVault({ files: { "散步.md": "v0" } });
    const local = createMemoryLocalFolder({});
    const { base } = await sync(local, memory, EMPTY_MIRROR_BASE);
    await local.write(path("散步.md"), encodeUtf8("mine"), base.files["散步.md"]);
    await writeOnServer(memory, "散步.md", "theirs");
    const failing: ServerVault = {
      ...memory,
      create: async (at, content, options) =>
        // A refusal that skips only the copy, which stays in the folder.
        at.includes("衝突") ? err(new AlreadyExists(at)) : memory.create(at, content, options),
    };
    const first = await sync(local, failing, base);
    // Saved and loaded again, as between two openings of the vault.
    const saved = parseLocalSyncState(
      JSON.parse(
        localStateText({
          cursor: first.cursor,
          base: first.base,
          skipped: first.skipped,
          reports: first.reports,
          unsentConflictCopies: first.unsentConflictCopies,
          modifiedAt: first.modifiedAt,
        }),
      ),
    );
    const loaded = saved ?? panic("not a sync state");

    await sync(local, memory, loaded.base, {
      unsentConflictCopies: loaded.unsentConflictCopies,
    });

    const problems = await memory.activity({ problems: true });
    expect(
      problems._tag === "Ok" ? problems.value.entries.map((entry) => entry.event) : [],
    ).toEqual([
      { type: "conflictCopy", path: "散步（Kushi 衝突 12-10 09.05）.md", from: "散步.md" },
    ]);
  });

  test("a file to mark as a conflict copy goes to the server marked so, once", async () => {
    const memory = createMemoryServerVault({ files: { "散步.md": "v0" } });
    const local = createMemoryLocalFolder({ "散步.md": "v0", "散步 copy.md": "mine" });

    const first = await sync(local, memory, EMPTY_MIRROR_BASE, {
      unsentConflictCopies: { "散步 copy.md": "散步.md" },
    });

    const problems = await memory.activity({ problems: true });
    expect(
      problems._tag === "Ok" ? problems.value.entries.map((entry) => entry.event) : [],
    ).toEqual([{ type: "conflictCopy", path: "散步 copy.md", from: "散步.md" }]);
    expect(first.unsentConflictCopies).toEqual({});
  });

  test("an attachment's conflict copy keeps its extension", async () => {
    const remote = createMemoryServerVault({ files: { "img/a.png": "v0" } });
    const local = createMemoryLocalFolder({});
    const { base } = await sync(local, remote, EMPTY_MIRROR_BASE);
    await local.write(path("img/a.png"), encodeUtf8("mine"), base.files["img/a.png"]);
    await writeOnServer(remote, "img/a.png", "theirs");

    await sync(local, remote, base);

    expect(local.files()["img/a（Kushi 衝突 12-10 09.05）.png"]).toBe("mine");
  });
});

// The property test ----------------------------------------------------------

const PATHS = ["a.md", "b.md", "d/c.md", "d/e/f.png"] as const;
/** Where moves go: the paths above, and others in folders not there yet. */
const TARGETS = [...PATHS, "g/c.md", "g/e/f.png", "h.md"] as const;
const FOLDERS = ["d", "d/e", "g", "g/e", "h"] as const;

type Side = "local" | "remote";

type Op =
  | { readonly side: Side; readonly type: "write"; readonly path: string; readonly text: string }
  | { readonly side: Side; readonly type: "delete"; readonly path: string }
  | { readonly side: Side; readonly type: "move"; readonly from: string; readonly to: string };

const sideArb = fc.constantFrom("local" as const, "remote" as const);

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({
    side: sideArb,
    type: fc.constant("write" as const),
    path: fc.constantFrom(...PATHS),
    text: fc.string({ maxLength: 6 }),
  }),
  fc.record({
    side: sideArb,
    type: fc.constant("delete" as const),
    path: fc.constantFrom(...PATHS),
  }),
  // A file renamed, or a folder renamed with what is in it. Files and
  // folders keep apart names, so no file stands where the other side has a
  // folder (a clash the mirror skips, see "kindClash").
  fc.record({
    side: sideArb,
    type: fc.constant("move" as const),
    from: fc.constantFrom(...TARGETS),
    to: fc.constantFrom(...TARGETS),
  }),
  fc.record({
    side: sideArb,
    type: fc.constant("move" as const),
    from: fc.constantFrom(...FOLDERS),
    to: fc.constantFrom(...FOLDERS),
  }),
);

/** Moves the file or folder at `from` to `to` on `side`, if it can be. */
const move = async (op: Op & { type: "move" }, local: MemoryLocalFolder, remote: ServerVault) => {
  const from = path(op.from);
  const to = path(op.to);
  if (isWithin(to, from)) return;
  if (op.side === "local") {
    await local.rename(from, to, local.hashOf(from));
  } else {
    await remote.move(from, to, { links: "keep" });
  }
};

/** Applies `op` to its side, as a user or another device would. */
const apply = async (op: Op, local: MemoryLocalFolder, remote: ServerVault) => {
  if (op.type === "move") return move(op, local, remote);
  const at = path(op.path);
  if (op.side === "local") {
    const current = local.hashOf(at);
    if (op.type === "write") await local.write(at, encodeUtf8(op.text), current);
    else if (current !== undefined) await local.deleteFile(at, current);
  } else if (op.type === "write") {
    await writeOnServer(remote, op.path, op.text);
  } else {
    const version = await versionOn(remote, op.path);
    if (version !== undefined) await remote.deleteFile(at, version);
  }
  return undefined;
};

describe("a mirror whose cursor the server no longer keeps", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("lists both sides again: what changed here is sent, and nothing is taken as deleted", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    const remote = createMemoryServerVault({ files: { "a.md": "v0", "b.md": "v0" } });
    const local = createMemoryLocalFolder({});
    const first = await sync(local, remote, EMPTY_MIRROR_BASE);
    await writeOnServer(remote, "b.md", "theirs");
    await local.write(path("a.md"), encodeUtf8("mine"), first.base.files["a.md"]);
    await local.write(path("新.md"), encodeUtf8("new here"), undefined);
    vi.setSystemTime(Date.now() + 91 * 24 * 60 * 60 * 1000);
    const expired = await remote.changesSince(first.cursor);

    const report = await sync(local, remote, first.base);

    const expected = { "a.md": "mine", "b.md": "theirs", "新.md": "new here" };
    expect(expired._tag === "Err" ? expired.error._tag : "Ok").toBe("CursorExpired");
    expect(await serverFiles(remote)).toEqual(expected);
    expect(local.files()).toEqual(expected);
    expect([report.deletedOnServer, report.deletedLocally]).toEqual([[], []]);
  });
});

describe("a mirror the server stops accepting the sign-in of", () => {
  test("stops the sync with Unauthenticated, rather than skipping the file", async () => {
    const memory = createMemoryServerVault({ files: { "a.md": "一" } });
    const remote: ServerVault = { ...memory, read: async () => err(new Unauthenticated()) };

    const synced = await syncMirror({
      local: createMemoryLocalFolder({}),
      remote,
      base: EMPTY_MIRROR_BASE,
      now: () => AT,
    });

    expect(synced).toEqual(err(new Unauthenticated()));
  });
});

describe("a file the server would not take", () => {
  // Small limits, so the test need not hold 100 MB.
  const limits = { attachment: 10, note: 8, unhashedUpload: 10 };

  test("is left unsent and reported with its size and the limit; the other files sync", async () => {
    const remote = createMemoryServerVault({ files: {} }, { limits });
    const local = createMemoryLocalFolder({
      "a.md": "short",
      "錄影.mp4": "x".repeat(12),
      "長.md": "y".repeat(9),
    });

    const report = await sync(local, remote, EMPTY_MIRROR_BASE, { limits });

    expect(await serverFiles(remote)).toEqual({ "a.md": "short" });
    expect(report.unsynced).toEqual([
      { path: "錄影.mp4", reason: { _tag: "TooLarge", size: 12, limit: 10 } },
      { path: "長.md", reason: { _tag: "TooLarge", size: 9, limit: 8 } },
    ]);
    expect(report.base.files).not.toHaveProperty("錄影.mp4");
  });

  test("once it shrinks, the next sync sends it and reports nothing", async () => {
    const remote = createMemoryServerVault({ files: {} }, { limits });
    const local = createMemoryLocalFolder({ "錄影.mp4": "x".repeat(12) });
    const { base } = await sync(local, remote, EMPTY_MIRROR_BASE, { limits });

    await local.write(path("錄影.mp4"), encodeUtf8("small"), local.hashOf(path("錄影.mp4")));
    const report = await sync(local, remote, base, { limits });

    expect(report.unsynced).toEqual([]);
    expect(await serverFiles(remote)).toEqual({ "錄影.mp4": "small" });
  });

  test("refused by the server as too large, is reported with the server's limit", async () => {
    const remote = createMemoryServerVault({ files: {} }, { limits: { ...limits, attachment: 4 } });
    const local = createMemoryLocalFolder({ "a.png": "x".repeat(6), "b.md": "b" });

    const report = await sync(local, remote, EMPTY_MIRROR_BASE, { limits });

    expect(report.unsynced).toEqual([
      { path: "a.png", reason: { _tag: "TooLarge", size: 6, limit: 4 } },
    ]);
    expect(await serverFiles(remote)).toEqual({ "b.md": "b" });
  });
});

describe("a file the server fails on", () => {
  /** `memory`, but failing with `error` on any upload or read of the file at `broken`. */
  const failingOn = (
    memory: ServerVault,
    broken: string,
    error: ServerFailed | ServerUnreachable,
  ): ServerVault => ({
    ...memory,
    create: async (at, content) => (at === broken ? err(error) : memory.create(at, content)),
    write: async (at, content, expected) =>
      at === broken ? err(error) : memory.write(at, content, expected),
    read: async (at) => (at === broken ? err(error) : memory.read(at)),
  });

  test("with a 5xx, only that file fails: the others sync, the report lists it", async () => {
    const memory = createMemoryServerVault({ files: { "down.md": "theirs" } });
    const remote = failingOn(memory, "b.md", new ServerFailed(503));
    const local = createMemoryLocalFolder({ "a.md": "a", "b.md": "b", "c.md": "c" });

    const report = await sync(local, remote, EMPTY_MIRROR_BASE);

    expect(await serverFiles(memory)).toEqual({ "a.md": "a", "c.md": "c", "down.md": "theirs" });
    expect(local.files()["down.md"]).toBe("theirs");
    expect(report.unsynced).toEqual([
      { path: "b.md", reason: { _tag: "ServerFailed", status: 503 } },
    ]);
    expect(report.base.files).not.toHaveProperty("b.md");
  });

  test("with a 5xx on a download, only that file fails", async () => {
    const memory = createMemoryServerVault({ files: { "a.md": "a", "b.md": "b" } });
    const local = createMemoryLocalFolder({});

    const report = await sync(
      local,
      failingOn(memory, "b.md", new ServerFailed(500)),
      EMPTY_MIRROR_BASE,
    );

    expect(local.files()).toEqual({ "a.md": "a" });
    expect(report.unsynced).toEqual([
      { path: "b.md", reason: { _tag: "ServerFailed", status: 500 } },
    ]);
  });

  test("out of reach, the sync stops as before", async () => {
    const memory = createMemoryServerVault({ files: {} });
    const offline = new ServerUnreachable("connection refused");
    const remote = failingOn(memory, "b.md", offline);
    const local = createMemoryLocalFolder({ "a.md": "a", "b.md": "b" });

    const synced = await syncMirror({ local, remote, base: EMPTY_MIRROR_BASE, now: () => AT });

    expect(synced).toEqual(err(offline));
  });
});

describe("reporting (回報) the files that did not sync", () => {
  // Small limits, so the test need not hold 100 MB.
  const limits = { attachment: 10, note: 8, unhashedUpload: 10 };

  /** A memory server whose activity log is at `AT`, as the sync's clock. */
  const serverAt = (seed: Record<string, string> = {}) =>
    createMemoryServerVault({ files: seed }, { limits, now: () => AT.getTime() });

  /** The reports in the activity log of `server`, newest first. */
  const reports = async (server: ServerVault): Promise<string[]> => {
    const read = await server.activity();
    if (read._tag === "Err") return panic("activity failed", read.error);
    return read.value.entries.flatMap(({ event }) =>
      event.type === "unsynced"
        ? [
            `unsynced ${event.path} ${event.reason._tag}${event.keptIn === undefined ? "" : ` in ${event.keptIn}`}`,
          ]
        : event.type === "resolved"
          ? [`resolved ${event.path} ${event.how}`]
          : [],
    );
  };

  /** Syncs again and again, each sync going on from where the last left off. */
  const syncing = (local: MemoryLocalFolder, remote: ServerVault) => {
    let last: MirrorReport | undefined;
    return async (options: Partial<MirrorOptions> = {}): Promise<MirrorReport> => {
      last = await sync(local, remote, last?.base ?? EMPTY_MIRROR_BASE, {
        limits,
        ...(last === undefined ? {} : { reports: last.reports }),
        ...options,
      });
      return last;
    };
  };

  test("a file too large is reported once, however many syncs leave it, and once more when it shrinks", async () => {
    const remote = serverAt();
    const local = createMemoryLocalFolder({ "錄影.mp4": "x".repeat(12) });
    const next = syncing(local, remote);

    await next({ folderName: "筆記" });
    await next({ folderName: "筆記" });
    await next({ folderName: "筆記" });
    const once = await reports(remote);
    await local.write(path("錄影.mp4"), encodeUtf8("small"), local.hashOf(path("錄影.mp4")));
    await next({ folderName: "筆記" });
    await next({ folderName: "筆記" });

    expect(once).toEqual(["unsynced 錄影.mp4 TooLarge in 筆記"]);
    expect(await reports(remote)).toEqual([
      "resolved 錄影.mp4 synced",
      "unsynced 錄影.mp4 TooLarge in 筆記",
    ]);
  });

  test("a file the server fails on is reported once while it is tried again, and once more when it syncs", async () => {
    const memory = serverAt();
    const broken = {
      ...memory,
      create: async () => err(new ServerFailed(503)),
    } satisfies ServerVault;
    const local = createMemoryLocalFolder({ "a.md": "a" });
    let base = EMPTY_MIRROR_BASE;
    let reported: MirrorReport["reports"] | undefined;
    const next = async (remote: ServerVault) => {
      const done = await sync(
        local,
        remote,
        base,
        reported === undefined ? {} : { reports: reported },
      );
      ({ base } = done);
      reported = done.reports;
    };

    await next(broken);
    await next(broken);
    await next(broken);
    const whileFailing = await reports(memory);
    await next(memory);

    expect(whileFailing).toEqual(["unsynced a.md ServerFailed"]);
    expect(await reports(memory)).toEqual(["resolved a.md synced", "unsynced a.md ServerFailed"]);
  });

  test("a file whose reason changes has the old reason resolved before the new one is reported", async () => {
    const memory = serverAt();
    const broken = {
      ...memory,
      create: async () => err(new ServerFailed(503)),
    } satisfies ServerVault;
    const local = createMemoryLocalFolder({ "a.md": "a" });
    const first = await sync(local, broken, EMPTY_MIRROR_BASE, { limits });
    await local.write(path("a.md"), encodeUtf8("x".repeat(12)), local.hashOf(path("a.md")));

    await sync(local, memory, first.base, { limits, reports: first.reports });

    expect(await reports(memory)).toEqual([
      "unsynced a.md TooLarge",
      "resolved a.md reasonChanged",
      "unsynced a.md ServerFailed",
    ]);
  });

  test("a file no longer synced, excluded or deleted, is reported resolved so", async () => {
    const remote = serverAt();
    const local = createMemoryLocalFolder({ "a.mp4": "x".repeat(12), "b.mp4": "y".repeat(12) });
    const next = syncing(local, remote);
    await next();

    await local.write(path(".kushi/ignore"), encodeUtf8("a.mp4\n"), undefined);
    await local.deleteFile(path("b.mp4"), local.hashOf(path("b.mp4")) ?? panic("no b.mp4"));
    await next();

    expect(await reports(remote)).toEqual([
      "resolved b.mp4 deleted",
      "resolved a.mp4 excluded",
      "unsynced b.mp4 TooLarge",
      "unsynced a.mp4 TooLarge",
    ]);
  });

  test("reports made while the server cannot take them wait, and go with the next sync", async () => {
    const remote = serverAt();
    const offline = {
      ...remote,
      report: async () => err(new ServerUnreachable("connection refused")),
    } satisfies ServerVault;
    const local = createMemoryLocalFolder({ "錄影.mp4": "x".repeat(12) });
    const first = await sync(local, offline, EMPTY_MIRROR_BASE, { limits });
    const unsentAfterFirst = first.reports.unsent.length;

    const second = await sync(local, remote, first.base, { limits, reports: first.reports });

    expect(unsentAfterFirst).toBe(1);
    expect(second.reports.unsent).toEqual([]);
    expect(await reports(remote)).toEqual(["unsynced 錄影.mp4 TooLarge"]);
  });

  test("what was reported is kept with the folder's sync state, so starting again reports nothing twice", async () => {
    const remote = serverAt();
    const local = createMemoryLocalFolder({ "錄影.mp4": "x".repeat(12) });
    const first = await sync(local, remote, EMPTY_MIRROR_BASE, { limits });
    const saved = localStateText({
      cursor: first.cursor,
      base: first.base,
      skipped: first.skipped,
      reports: first.reports,
      unsentConflictCopies: first.unsentConflictCopies,
      modifiedAt: first.modifiedAt,
    });

    const loaded = parseLocalSyncState(JSON.parse(saved)) ?? panic("not a sync state");
    await sync(local, remote, loaded.base, { limits, reports: loaded.reports });

    expect(await reports(remote)).toEqual(["unsynced 錄影.mp4 TooLarge"]);
  });
});

describe("the full mirror, whatever both sides do in between", () => {
  test("after a sync both sides hold the same files, and no side's change is lost", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.array(opArb, { maxLength: 8 }), { minLength: 1, maxLength: 4 }),
        async (rounds) => {
          const local = createMemoryLocalFolder({});
          const remote = createMemoryServerVault({ files: {} });
          let base = EMPTY_MIRROR_BASE;
          for (const ops of rounds) {
            const before = local.files();
            for (const op of ops) await apply(op, local, remote);
            const sideFiles = { local: local.files(), remote: await serverFiles(remote) };

            ({ base } = await sync(local, remote, base));

            const after = local.files();
            expect(await serverFiles(remote)).toEqual(after);
            // Every file a side holds right before the sync, changed since
            // the last one, is somewhere afterwards: at its path or in a copy.
            const values = Object.values(after);
            for (const side of ["local", "remote"] as const) {
              for (const [at, content] of Object.entries(sideFiles[side])) {
                if (before[at] === content) continue;
                expect(values).toContain(content);
              }
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

test("a file moved into .trash/ is deleted on the server, which keeps it in its own trash", async () => {
  const remote = createMemoryServerVault({ files: { "日記/想法.md": "想法", "a.md": "a" } });
  const local = createMemoryLocalFolder({});
  const { base } = await sync(local, remote, EMPTY_MIRROR_BASE);

  await local.rename(path("日記/想法.md"), path(".trash/日記/想法.md"), base.files["日記/想法.md"]);
  await sync(local, remote, base);

  expect(await serverFiles(remote)).toEqual({ "a.md": "a" });
  const trash = await remote.trash();
  expect(trash._tag === "Ok" && trash.value.map((file) => file.path)).toEqual(["日記/想法.md"]);
  expect(local.files()).toEqual({ "a.md": "a", ".trash/日記/想法.md": "想法" });
});

test("a sync counts only the files that differ between the two sides", async () => {
  const remote = createMemoryServerVault({ files: { "a.md": "a", "b.md": "b" } });
  const local = createMemoryLocalFolder({});
  const first = await sync(local, remote, EMPTY_MIRROR_BASE);
  await local.write(path("c.md"), encodeUtf8("c"), undefined);
  await local.write(path("d.md"), encodeUtf8("d"), undefined);
  await writeOnServer(remote, "a.md", "a2");
  const progress: [number, number][] = [];

  await sync(local, remote, first.base, {
    onProgress: (done, total) => progress.push([done, total]),
  });

  expect(progress).toEqual([
    [0, 3],
    [1, 3],
    [2, 3],
    [3, 3],
  ]);
});

test("a sync leaves the excluded files out of its count", async () => {
  const remote = createMemoryServerVault({ files: { "a.md": "a" } });
  const local = createMemoryLocalFolder({ ".DS_Store": "x", ".git/HEAD": "ref" });
  const progress: [number, number][] = [];

  await sync(local, remote, EMPTY_MIRROR_BASE, {
    onProgress: (done, total) => progress.push([done, total]),
  });

  expect(progress).toEqual([
    [0, 1],
    [1, 1],
  ]);
});

test("a sync tells how many of the files it looks at it has gone through", async () => {
  const remote = createMemoryServerVault({ files: { "a.md": "a", "b.md": "b", "c.png": "c" } });
  const local = createMemoryLocalFolder({});
  const progress: [number, number][] = [];

  await syncMirror({
    local,
    remote,
    base: EMPTY_MIRROR_BASE,
    now: () => AT,
    onProgress: (done, total) => progress.push([done, total]),
  });

  expect(progress).toEqual([
    [0, 3],
    [1, 3],
    [2, 3],
    [3, 3],
  ]);
});

describe("what an earlier sync sent, but failed before its state was kept", () => {
  /** A folder and a server in sync holding `files`, and a sync that fails at the file z.md. */
  const failingLater = async (files: Record<string, string>) => {
    const memory = createMemoryServerVault({ files });
    const local = createMemoryLocalFolder({});
    const { base } = await sync(local, memory, EMPTY_MIRROR_BASE);
    const sent = noSentChanges();
    const failing: ServerVault = {
      ...memory,
      create: async (at, ...rest) =>
        at === "z.md" ? err(new ServerUnreachable("offline")) : memory.create(at, ...rest),
    };
    const failedSync = async () => {
      await local.write(path("z.md"), encodeUtf8("z"), undefined);
      const failed = await syncMirror({ local, remote: failing, base, now: () => AT, sent });
      expect(failed._tag).toBe("Err");
    };
    const next = async () => {
      const report = await sync(local, memory, base, { sent });
      settleSent(sent, report);
      return report;
    };
    return { memory, local, sent, failedSync, next };
  };
  const remove = async (local: MemoryLocalFolder, raw: string) =>
    local.deleteFile(path(raw), local.hashOf(path(raw)) ?? panic(`${raw} is not there`));

  test("a file it deleted, put back since, stays, and goes to the server again", async () => {
    const { memory, local, failedSync, next } = await failingLater({ "a.md": "" });
    await remove(local, "a.md");
    await failedSync();
    expect(await serverFiles(memory)).toEqual({});
    await local.write(path("a.md"), encodeUtf8(""), undefined);

    await next();

    expect(local.files()).toEqual({ "a.md": "", "z.md": "z" });
    expect(await serverFiles(memory)).toEqual({ "a.md": "", "z.md": "z" });
  });

  test("a file it made, deleted since, does not come back", async () => {
    const { memory, local, failedSync, next } = await failingLater({});
    await local.write(path("a.md"), encodeUtf8("甲"), undefined);
    await failedSync();
    expect(await serverFiles(memory)).toEqual({ "a.md": "甲" });
    await remove(local, "a.md");

    await next();

    expect(local.files()).toEqual({ "z.md": "z" });
    expect(await serverFiles(memory)).toEqual({ "z.md": "z" });
  });

  test("a file it made, deleted here and changed on another device since, comes down", async () => {
    const { memory, local, failedSync, next } = await failingLater({});
    await local.write(path("a.md"), encodeUtf8("甲"), undefined);
    await failedSync();
    await remove(local, "a.md");
    await writeOnServer(memory, "a.md", "theirs");

    await next();

    expect(local.files()).toEqual({ "a.md": "theirs", "z.md": "z" });
  });

  test("once a sync got through, another device's delete is taken as one again", async () => {
    const { memory, local, sent, failedSync, next } = await failingLater({ "a.md": "甲" });
    await remove(local, "a.md");
    await failedSync();
    await local.write(path("a.md"), encodeUtf8("甲"), undefined);
    const { base } = await next();
    expect(sent).toEqual(noSentChanges());

    const version = (await versionOn(memory, "a.md")) ?? panic("a.md is not on the server");
    await memory.deleteFile(path("a.md"), version);
    await sync(local, memory, base, { sent });

    expect(local.files()).toEqual({ "z.md": "z" });
  });

  test("a delete the server failed on, but made, is remembered until a sync settles the file", async () => {
    const memory = createMemoryServerVault({ files: { "a.md": "甲" } });
    const local = createMemoryLocalFolder({});
    const { base } = await sync(local, memory, EMPTY_MIRROR_BASE);
    const sent = noSentChanges();
    const failing: ServerVault = {
      ...memory,
      deleteFile: async (...args) => {
        await memory.deleteFile(...args);
        return err(new ServerFailed(500));
      },
    };
    await remove(local, "a.md");
    const first = await sync(local, failing, base, { sent });
    settleSent(sent, first);
    await local.write(path("a.md"), encodeUtf8("甲"), undefined);

    await sync(local, memory, first.base, { sent, reports: first.reports });

    expect(local.files()).toEqual({ "a.md": "甲" });
    expect(await serverFiles(memory)).toEqual({ "a.md": "甲" });
  });
});

/** What changed on the server since `cursor`, as `type from→to` or `type path` lines. */
const changesOn = async (server: ServerVault, cursor: string): Promise<string[]> => {
  const changes = await server.changesSince(cursor);
  if (changes._tag === "Err") return panic("changesSince failed", changes.error);
  return changes.value.changes.map((change) => {
    switch (change.type) {
      case "moveFile":
      case "moveFolder":
        return `${change.type} ${change.from}→${change.to}`;
      case "create":
        return `create ${change.entry.path}`;
      case "write":
      case "delete":
        return `${change.type} ${change.path}`;
      default:
        return unreachable(change);
    }
  });
};

/** Moves a file or folder in the local folder, as Obsidian would. */
const renameIn = async (local: MemoryLocalFolder, from: string, to: string) => {
  const renamed = await local.rename(path(from), path(to), local.hashOf(path(from)));
  if (renamed._tag === "Err") panic(`could not rename ${from}`, renamed.error);
};

/** An empty local folder and a server holding `files`, after their first sync. */
const inSync = async (files: Record<string, string>) => {
  const remote = createMemoryServerVault({ files });
  const local = createMemoryLocalFolder({});
  const { base, cursor } = await sync(local, remote, EMPTY_MIRROR_BASE);
  return { remote, local, base, cursor };
};

test("a file another program saves while the sync downloads it is kept as a conflict copy", async () => {
  const { remote, local, base } = await inSync({ "a.md": "v0" });
  await writeOnServer(remote, "a.md", "server");
  let saved = false;
  const savedMeanwhile: ServerVault = {
    ...remote,
    read: async (at) => {
      if (!saved) {
        saved = true;
        await local.write(path("a.md"), encodeUtf8("obsidian"), local.hashOf(path("a.md")));
      }
      return remote.read(at);
    },
  };

  await sync(local, savedMeanwhile, base);

  const expected = { "a.md": "server", "a（Kushi 衝突 12-10 09.05）.md": "obsidian" };
  expect(local.files()).toEqual(expected);
  expect(await serverFiles(remote)).toEqual(expected);
});

describe("renames made outside Kushi", () => {
  test("a note renamed locally is moved on the server, keeping its history; links Obsidian rewrote go up as edits", async () => {
    const { remote, local, base, cursor } = await inSync({
      "舊.md": "內容",
      "連結.md": "見 [[舊]]",
    });
    const before = await versionOn(remote, "舊.md");
    await renameIn(local, "舊.md", "新.md");
    await local.write(path("連結.md"), encodeUtf8("見 [[新]]"), base.files["連結.md"]);

    await sync(local, remote, base);

    expect(await serverFiles(remote)).toEqual({ "新.md": "內容", "連結.md": "見 [[新]]" });
    expect(await changesOn(remote, cursor)).toEqual(["moveFile 舊.md→新.md", "write 連結.md"]);
    expect(await versionOn(remote, "新.md")).toBe(before);
  });

  test("a folder renamed locally is one folder move on the server", async () => {
    const { remote, local, base, cursor } = await inSync({
      "舊/a.md": "a",
      "舊/內/b.md": "b",
      "舊/c.png": "png",
      "x.md": "x",
    });
    await renameIn(local, "舊", "新");

    await sync(local, remote, base);

    const expected = { "新/a.md": "a", "新/內/b.md": "b", "新/c.png": "png", "x.md": "x" };
    expect(await serverFiles(remote)).toEqual(expected);
    expect(local.files()).toEqual(expected);
    expect(await changesOn(remote, cursor)).toEqual(["moveFolder 舊→新"]);
  });

  test("a folder moved on another device is renamed here in one step, nothing downloaded again", async () => {
    const { remote, local, base } = await inSync({
      "舊/a.md": "a",
      "舊/內/b.md": "b",
      "x.md": "x",
    });
    await remote.move(path("舊"), path("甲/新"), { links: "keep" });
    const done: string[] = [];
    const watchedServer: ServerVault = {
      ...remote,
      read: async (at) => {
        done.push(`read ${at}`);
        return remote.read(at);
      },
    };
    const watchedFolder: MemoryLocalFolder = {
      ...local,
      write: async (at, ...rest) => {
        done.push(`write ${at}`);
        return local.write(at, ...rest);
      },
      deleteFile: async (at, ...rest) => {
        done.push(`delete ${at}`);
        return local.deleteFile(at, ...rest);
      },
      rename: async (from, to, ...rest) => {
        done.push(`rename ${from}→${to}`);
        return local.rename(from, to, ...rest);
      },
    };

    await sync(watchedFolder, watchedServer, base);

    const expected = { "甲/新/a.md": "a", "甲/新/內/b.md": "b", "x.md": "x" };
    expect(local.files()).toEqual(expected);
    expect(await serverFiles(remote)).toEqual(expected);
    expect(done).toEqual(["rename 舊→甲/新"]);
  });
});

describe("excluded paths", () => {
  test("nothing excluded moves either way, and its going away deletes nothing", async () => {
    const onServer = {
      "a.md": "a",
      ".obsidian/app.json": "server's obsidian",
      "node_modules/x.js": "server's module",
    };
    const remote = createMemoryServerVault({ files: onServer });
    const local = createMemoryLocalFolder({
      "node_modules/y.js": "local module",
      ".git/HEAD": "ref",
    });

    const { base } = await sync(local, remote, EMPTY_MIRROR_BASE);
    await sync(local, remote, base);

    expect(local.files()).toEqual({
      "a.md": "a",
      "node_modules/y.js": "local module",
      ".git/HEAD": "ref",
    });
    expect(await serverFiles(remote)).toEqual(onServer);
  });

  test("a file moved into an excluded folder is deleted on the server, kept locally", async () => {
    const { remote, local, base } = await inSync({ "a.md": "a" });
    await renameIn(local, "a.md", "node_modules/a.md");

    await sync(local, remote, base);

    expect(await serverFiles(remote)).toEqual({});
    expect(local.files()).toEqual({ "node_modules/a.md": "a" });
  });

  test("moving into and out of an excluded folder is a delete and a create, never a rename", async () => {
    const remote = createMemoryServerVault({ files: { "a.md": "同" } });
    const local = createMemoryLocalFolder({ "node_modules/舊.md": "同" });
    const { base, cursor } = await sync(local, remote, EMPTY_MIRROR_BASE);
    await renameIn(local, "a.md", "node_modules/a.md");
    await renameIn(local, "node_modules/舊.md", "b.md");

    await sync(local, remote, base);

    expect(await serverFiles(remote)).toEqual({ "b.md": "同" });
    expect((await changesOn(remote, cursor)).toSorted()).toEqual(["create b.md", "delete a.md"]);
    expect(local.files()).toEqual({ "node_modules/a.md": "同", "b.md": "同" });
  });

  test("a file the rules come to exclude after it synced is deleted on neither side", async () => {
    const { remote, local, base } = await inSync({ "drafts/a.md": "draft", "b.md": "b" });
    await local.write(path(".kushi/ignore"), encodeUtf8("drafts/\n"), undefined);

    const next = await sync(local, remote, base);
    await sync(local, remote, next.base);

    const expected = { ".kushi/ignore": "drafts/\n", "drafts/a.md": "draft", "b.md": "b" };
    expect(local.files()).toEqual(expected);
    expect(await serverFiles(remote)).toEqual(expected);
  });
});

describe("file names this device cannot hold", () => {
  test("are skipped and told of, and stay on the server", async () => {
    const onServer = { "a.md": "a", "問題:冒號.md": "colon" };
    const remote = createMemoryServerVault({ files: onServer });
    const memory = createMemoryLocalFolder({});
    const local: MemoryLocalFolder = {
      ...memory,
      write: async (at, ...rest) =>
        at.includes(":") ? err(new CannotHoldName(at, "冒號")) : memory.write(at, ...rest),
    };

    const first = await sync(local, remote, EMPTY_MIRROR_BASE);
    await sync(local, remote, first.base);

    expect(first.skipped).toMatchObject([{ path: "問題:冒號.md", reason: "cannotHold" }]);
    expect(local.files()).toEqual({ "a.md": "a" });
    expect(await serverFiles(remote)).toEqual(onServer);
  });

  test("on a case-insensitive file system the second of two names differing in case is skipped", async () => {
    const onServer = { "Note.md": "upper", "note.md": "lower" };
    const remote = createMemoryServerVault({ files: onServer });
    const local = createMemoryLocalFolder({}, { caseSensitive: false });

    const { base, skipped } = await sync(local, remote, EMPTY_MIRROR_BASE);
    await sync(local, remote, base);

    expect(skipped).toMatchObject([{ reason: "caseClash" }]);
    expect(Object.keys(local.files())).toHaveLength(1);
    expect(await serverFiles(remote)).toEqual(onServer);
  });
});
