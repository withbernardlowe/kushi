import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { notePath } from "../core/vault/vault-contract.ts";
import { err, ok, panic, type Result } from "../lib/result/index.ts";
import { decodeUtf8, encodeUtf8 } from "../lib/utf8/index.ts";
import type { SizeLimits } from "./limits.ts";
import { LocalFolderFailed } from "./local-folder.ts";
import { EMPTY_LOCAL_SYNC_STATE, type LocalSyncState, localStateText } from "./local-state.ts";
import { createMemoryLocalFolder, type MemoryLocalFolder } from "./memory-local-folder.ts";
import { createMemoryServerVault, type MemoryServerVault } from "./memory-server.ts";
import { type KnownFiles, type MirrorOptions, type ServerFile, syncMirror } from "./mirror.ts";
import { ServerFailed, ServerUnreachable, type ServerVault } from "./protocol.ts";
import { learnFrom, syncFiles } from "./sync-files.ts";

const AT = new Date(2026, 11, 10, 9, 5);

const unwrap = <T>(result: Result<T, unknown>): T =>
  result._tag === "Ok" ? result.value : panic("expected Ok", result.error);

/** Syncs in full, and gives what is kept: the sync state, and the versions in memory. */
const fullSync = async (
  local: MemoryLocalFolder,
  remote: ServerVault,
  { base, reports, unsentConflictCopies }: LocalSyncState,
  options: Partial<MirrorOptions> = {},
): Promise<{ readonly state: LocalSyncState; readonly known: KnownFiles }> => {
  const report = unwrap(
    await syncMirror({
      local,
      remote,
      base,
      reports,
      unsentConflictCopies,
      now: () => AT,
      ...options,
    }),
  );
  const { cursor, skipped, modifiedAt } = report;
  const state = {
    cursor,
    base: report.base,
    skipped,
    reports: report.reports,
    unsentConflictCopies: report.unsentConflictCopies,
    modifiedAt,
  };
  return { state, known: report.known };
};

type World = {
  readonly local: MemoryLocalFolder;
  readonly remote: MemoryServerVault;
  readonly state: LocalSyncState;
  readonly known: KnownFiles;
  /** Sets the time the server gives what is written from then on. */
  readonly setTime: (time: number) => void;
};

/** A folder and a vault holding `files`, synced in full once. */
const syncedWorld = async (
  files: Readonly<Record<string, string>>,
  options: { readonly caseSensitive?: boolean; readonly limits?: SizeLimits } = {},
): Promise<World> => {
  let time = 1000;
  const remote = createMemoryServerVault({ files }, { now: () => time });
  const local = createMemoryLocalFolder({}, options);
  const synced = await fullSync(local, remote, EMPTY_LOCAL_SYNC_STATE, options);
  return {
    local,
    remote,
    ...synced,
    setTime: (next) => {
      time = next;
    },
  };
};

/** Writes `text` at `raw` in the folder, over what is there. */
const writeHere = async (local: MemoryLocalFolder, raw: string, text: string) =>
  unwrap(await local.write(notePath(raw), encodeUtf8(text), local.hashOf(notePath(raw))));

/** Where Kushi puts the file at `raw` when it is deleted. */
const inTrash = (raw: string) => notePath(`.trash/${raw}`);

/** Deletes the file at `raw` in the folder as Kushi does: into `.trash/`. */
const trashHere = async (local: MemoryLocalFolder, raw: string) =>
  unwrap(await local.rename(notePath(raw), inTrash(raw), local.hashOf(notePath(raw)) ?? ""));

/** Renames the file at `from` in the folder. */
const moveHere = async (local: MemoryLocalFolder, from: string, to: string) =>
  unwrap(await local.rename(notePath(from), notePath(to), local.hashOf(notePath(from)) ?? ""));

/** Deletes the file at `raw` on the server, as another device. */
const deleteThere = async (remote: MemoryServerVault, raw: string) => {
  const { version } = unwrap(await remote.read(notePath(raw)));
  return unwrap(await remote.asDevice("手機").deleteFile(notePath(raw), version));
};

/** Writes `text` over the file at `raw` on the server, as another device. */
const writeThere = async (remote: MemoryServerVault, raw: string, text: string) => {
  const there = unwrap(await remote.read(notePath(raw)));
  return unwrap(
    await remote.asDevice("手機").write(notePath(raw), encodeUtf8(text), there.version),
  );
};

/** Every file on the server with its text, and every folder. */
const onServer = async (server: ServerVault): Promise<Record<string, string>> => {
  const { entries } = unwrap(await server.list());
  const texts = entries.map(async (entry): Promise<[string, string]> => [
    entry.path,
    entry.kind === "folder"
      ? "(folder)"
      : unwrap(decodeUtf8(unwrap(await server.read(entry.path)).content)),
  ]);
  return Object.fromEntries(await Promise.all(texts));
};

/** `remote`, failing the test when it is listed: only a full sync lists. */
const neverListed = (remote: ServerVault): ServerVault => ({
  ...remote,
  list: async () => panic("the server was listed"),
});
const neverWalked = (local: MemoryLocalFolder): MemoryLocalFolder => ({
  ...local,
  list: async () => panic("the folder was listed"),
});

/** Syncs only `paths` of `world`, Kushi having deleted those of `deleted`; it may list neither side. */
const syncOnly = (
  { local, remote, state, known }: World,
  paths: readonly string[],
  options: {
    readonly remote?: ServerVault;
    readonly limits?: SizeLimits;
    readonly deleted?: readonly string[];
  } = {},
) =>
  syncFiles({
    local: neverWalked(local),
    remote: neverListed(options.remote ?? remote),
    state,
    known,
    paths: paths.map(notePath),
    deleted: new Map((options.deleted ?? []).map((raw) => [raw, inTrash(raw)])),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
  });

describe("syncing only the files changed here (單檔同步)", () => {
  test("a file modified leaves the same files and sync state as a full sync", async () => {
    const modified = async () => {
      const world = await syncedWorld({ "a.md": "甲", "工作/b.md": "乙", "c.md": "丙" });
      world.setTime(2000);
      await writeHere(world.local, "工作/b.md", "乙改");
      return world;
    };
    const one = await modified();
    const full = await modified();

    const synced = await syncOnly(one, ["工作/b.md"]);
    const { state } = await fullSync(full.local, full.remote, full.state);

    expect(synced.rest).toEqual(ok(undefined));
    expect(await onServer(one.remote)).toMatchObject({ "工作/b.md": "乙改" });
    expect(await onServer(one.remote)).toEqual(await onServer(full.remote));
    expect(one.local.files()).toEqual(full.local.files());
    // As the file holds it, the order of the paths too.
    expect(localStateText(synced.state)).toBe(localStateText(state));
  });

  /** What a change leaves, synced alone and in full: each in a world of its own. */
  const bothWays = async (
    files: Readonly<Record<string, string>>,
    change: (local: MemoryLocalFolder) => Promise<unknown>,
    paths: readonly string[],
    deleted: readonly string[] = [],
  ) => {
    const changed = async () => {
      const world = await syncedWorld(files);
      world.setTime(2000);
      await change(world.local);
      return world;
    };
    const one = await changed();
    const full = await changed();
    const synced = await syncOnly(one, paths, { deleted });
    const { state } = await fullSync(full.local, full.remote, full.state);
    expect(synced.rest).toEqual(ok(undefined));
    expect(await onServer(one.remote)).toEqual(await onServer(full.remote));
    expect(one.local.files()).toEqual(full.local.files());
    expect(localStateText(synced.state)).toBe(localStateText(state));
    return { ...one, synced };
  };

  test("a new note and a new attachment leave the same as a full sync", async () => {
    const { remote, synced } = await bothWays(
      { "a.md": "甲", "工作/b.md": "乙" },
      async (local) => {
        await writeHere(local, "工作/c.md", "丙");
        await writeHere(local, "圖.png", "圖");
      },
      ["工作/c.md", "圖.png"],
    );

    expect(await onServer(remote)).toMatchObject({ "工作/c.md": "丙", "圖.png": "圖" });
    expect(synced.sent.map(({ path }) => path)).toEqual(["工作/c.md", "圖.png"]);
  });

  test("a file Kushi deleted leaves the same as a full sync, and is in the server's trash", async () => {
    const { local, remote, synced } = await bothWays(
      { "a.md": "甲", "工作/b.md": "乙" },
      (each) => trashHere(each, "工作/b.md"),
      ["工作/b.md"],
      ["工作/b.md"],
    );

    expect(await onServer(remote)).toEqual({ "a.md": "甲", 工作: "(folder)" });
    expect(unwrap(await remote.trash()).map(({ path }) => path)).toEqual(["工作/b.md"]);
    expect(local.files()).toEqual({ "a.md": "甲", ".trash/工作/b.md": "乙" });
    expect(synced).toMatchObject({ sent: [], deleted: ["工作/b.md"], settled: ["工作/b.md"] });
  });

  test("a file edited, then deleted, before either was synced is deleted", async () => {
    const { remote } = await bothWays(
      { "a.md": "甲", "b.md": "乙" },
      async (local) => {
        await writeHere(local, "b.md", "乙改");
        await trashHere(local, "b.md");
      },
      ["b.md"],
      ["b.md"],
    );

    expect(await onServer(remote)).toEqual({ "a.md": "甲" });
  });

  test("a file made and deleted before it was synced sends nothing", async () => {
    const { remote } = await bothWays(
      { "a.md": "甲" },
      async (local) => {
        await writeHere(local, "b.md", "乙");
        await trashHere(local, "b.md");
      },
      ["b.md"],
      ["b.md"],
    );

    expect(await onServer(remote)).toEqual({ "a.md": "甲" });
  });

  test("saved again and again, each save goes on the version the last one made", async () => {
    let world = await syncedWorld({ "a.md": "甲" });
    for (const text of ["一", "二", "三"]) {
      await writeHere(world.local, "a.md", text);
      const { state, sent, rest } = await syncOnly(world, ["a.md"]);
      expect(rest).toEqual(ok(undefined));
      const known = new Map(world.known);
      for (const file of sent) known.set(file.path, file);
      world = { ...world, state, known };
    }

    expect(await onServer(world.remote)).toEqual({ "a.md": "三" });
  });

  test("a file synced already sends nothing, whatever is known of the server", async () => {
    const world = await syncedWorld({ "a.md": "甲" });

    const synced = await syncOnly({ ...world, known: new Map() }, ["a.md"]);

    expect(synced).toEqual({
      state: world.state,
      sent: [],
      deleted: [],
      settled: ["a.md"],
      rest: ok(undefined),
    });
  });

  test("a name the server holds in NFD is written there as it is spelled", async () => {
    const nfd = "caf\u00e9.md".normalize("NFD");
    const world = await syncedWorld({ [nfd]: "v0" });
    await writeHere(world.local, "caf\u00e9.md", "v1");

    expect((await syncOnly(world, ["caf\u00e9.md"])).rest).toEqual(ok(undefined));
    expect(await onServer(world.remote)).toEqual({ [nfd]: "v1" });
  });

  test("a report not sent before goes with it, as with a full sync", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    await writeHere(world.local, "a.md", "甲改");
    const report = {
      id: "one",
      at: Date.now(),
      event: { type: "imported", imported: 1, notImported: 0, failed: [] },
    } as const;
    const state = { ...world.state, reports: { reported: [], unsent: [report] } };

    const synced = await syncOnly({ ...world, state }, ["a.md"]);

    expect(synced.state.reports.unsent).toEqual([]);
    const { entries } = unwrap(await world.remote.activity());
    expect(entries.map(({ event }) => event.type)).toContain("imported");
  });
});

describe("what the single-file sync leaves to a full sync (退回完整同步)", () => {
  const LIMITS: SizeLimits = { note: 10, attachment: 10, unhashedUpload: 10 };
  type Case = {
    readonly files?: Readonly<Record<string, string>>;
    readonly options?: { readonly caseSensitive?: boolean; readonly limits?: SizeLimits };
    /** What happens after the first sync; gives the world as it then is. */
    readonly then: (world: World) => Promise<World | void>;
    readonly paths?: readonly string[];
    /** Those Kushi deleted, of `paths`. */
    readonly deleted?: readonly string[];
    readonly reason: string;
  };
  const cases: Readonly<Record<string, Case>> = {
    "no sync has finished yet": {
      then: async (world) => ({ ...world, state: EMPTY_LOCAL_SYNC_STATE }),
      reason: "neverSynced",
    },
    "the version on the server is not known": {
      then: async (world) => ({ ...world, known: new Map() }),
      reason: "unknownVersion",
    },
    "the version known is from before another tab's sync": {
      then: async (world) => {
        await writeHere(world.local, "a.md", "別的分頁存的");
        const { state } = await syncOnly(world, ["a.md"]);
        await writeHere(world.local, "a.md", "又改");
        return { ...world, state };
      },
      reason: "unknownVersion",
    },
    "both sides changed the file": {
      then: async ({ remote }) => {
        await writeThere(remote, "a.md", "手機改的");
      },
      reason: "changedThere",
    },
    "the server deleted the file": {
      then: async ({ remote }) => {
        const { version } = unwrap(await remote.read(notePath("a.md")));
        unwrap(await remote.deleteFile(notePath("a.md"), version));
      },
      reason: "changedThere",
    },
    "the server has a folder at the file's path": {
      then: async ({ remote }) => {
        const { version } = unwrap(await remote.read(notePath("a.md")));
        unwrap(await remote.deleteFile(notePath("a.md"), version));
        unwrap(await remote.createFolder(notePath("a.md")));
      },
      reason: "changedThere",
    },
    "both sides had a folder at the file's path": {
      files: { "b.md/c.md": "丙", "a.md": "甲" },
      then: async () => {},
      paths: ["b.md"],
      reason: "kindClash",
    },
    ".kushi/ignore changed here": {
      files: { "a.md": "甲", ".kushi/ignore": "" },
      then: ({ local }) => writeHere(local, ".kushi/ignore", "a.md\n"),
      reason: "rulesChanged",
    },
    ".kushi/ignore is new here": {
      then: ({ local }) => writeHere(local, ".kushi/ignore", "a.md\n"),
      reason: "rulesChanged",
    },
    ".kushi/ignore is gone here": {
      files: { "a.md": "甲", ".kushi/ignore": "" },
      then: async ({ local }) => {
        const path = notePath(".kushi/ignore");
        unwrap(await local.deleteFile(path, local.hashOf(path) ?? ""));
      },
      reason: "rulesChanged",
    },
    ".kushi/ignore is itself the file": {
      files: { "a.md": "甲", ".kushi/ignore": "" },
      then: async () => {},
      paths: [".kushi/ignore"],
      reason: "rulesChanged",
    },
    "the rules exclude the file": {
      files: { "a.md": "甲", ".kushi/ignore": "草稿/\n" },
      then: ({ local }) => writeHere(local, "草稿/b.md", "乙"),
      paths: ["草稿/b.md"],
      reason: "excluded",
    },
    "another file has the same name but for case, and the folder cannot hold both": {
      files: { "a.md": "甲", "A.md": "大寫" },
      options: { caseSensitive: false },
      then: async () => {},
      paths: ["A.md"],
      reason: "caseClash",
    },
    "the file is over the size limit": {
      options: { limits: LIMITS },
      then: ({ local }) => writeHere(local, "a.md", "超過上限的一篇筆記"),
      reason: "tooLarge",
    },
    "the file was left unsynced before": {
      options: { limits: LIMITS },
      then: async (world) => {
        const options = { limits: LIMITS };
        await writeHere(world.local, "a.md", "超過上限的一篇筆記");
        const after = await fullSync(world.local, world.remote, world.state, options);
        await writeHere(world.local, "a.md", "短");
        return { ...world, ...after };
      },
      reason: "leftBefore",
    },
    "a conflict copy is still to be sent": {
      then: async (world) => {
        await writeHere(world.local, "b（衝突）.md", "乙");
        const unsentConflictCopies = { "b（衝突）.md": "a.md" };
        return { ...world, state: { ...world.state, unsentConflictCopies } };
      },
      reason: "unsentConflictCopy",
    },
    "the server has a file where one is new here": {
      then: async ({ local, remote }) => {
        await writeHere(local, "b.md", "乙");
        unwrap(await remote.asDevice("手機").create(notePath("b.md"), encodeUtf8("手機的")));
      },
      paths: ["b.md"],
      reason: "changedThere",
    },
    "the server has a folder where a file is new here": {
      then: async ({ local, remote }) => {
        await writeHere(local, "b.md", "乙");
        unwrap(await remote.createFolder(notePath("b.md")));
      },
      paths: ["b.md"],
      reason: "changedThere",
    },
    "a new file is in a new folder": {
      files: { "a.md": "甲", "工作/b.md": "乙" },
      then: ({ local }) => writeHere(local, "工作/新/c.md", "丙"),
      paths: ["工作/新/c.md"],
      reason: "newFolder",
    },
    "a new file has the name of another but for case, and the folder cannot hold both": {
      options: { caseSensitive: false },
      then: ({ local }) => writeHere(local, "A.md", "大寫"),
      paths: ["A.md"],
      reason: "caseClash",
    },
    "a new file is over the size limit": {
      options: { limits: LIMITS },
      then: ({ local }) => writeHere(local, "b.md", "超過上限的一篇筆記"),
      paths: ["b.md"],
      reason: "tooLarge",
    },
    "a folder is new": {
      then: async ({ local }) => {
        unwrap(await local.createFolder(notePath("工作")));
      },
      paths: ["工作"],
      reason: "goneHere",
    },
    "the file is gone from the folder, and Kushi did not delete it": {
      then: async ({ local }) => {
        unwrap(await local.deleteFile(notePath("a.md"), local.hashOf(notePath("a.md")) ?? ""));
      },
      paths: ["a.md"],
      reason: "goneHere",
    },
    "another device changed the file deleted here": {
      then: async ({ local, remote }) => {
        await trashHere(local, "a.md");
        await writeThere(remote, "a.md", "手機改的");
      },
      paths: ["a.md"],
      deleted: ["a.md"],
      reason: "changedThere",
    },
    "another device deleted the file deleted here": {
      then: async ({ local, remote }) => {
        await trashHere(local, "a.md");
        await deleteThere(remote, "a.md");
      },
      paths: ["a.md"],
      deleted: ["a.md"],
      reason: "changedThere",
    },
    "the version of the file deleted here is not known": {
      then: async (world) => {
        await trashHere(world.local, "a.md");
        return { ...world, known: new Map() };
      },
      paths: ["a.md"],
      deleted: ["a.md"],
      reason: "unknownVersion",
    },
    "the file deleted here has the name of another but for case": {
      files: { "a.md": "甲", "A.md": "大寫" },
      options: { caseSensitive: false },
      then: async ({ local }) => {
        const [held] = Object.keys(local.files());
        await trashHere(local, held ?? "");
      },
      paths: ["A.md"],
      deleted: ["A.md"],
      reason: "caseClash",
    },
    "the trash is synced too, so what goes there moves": {
      files: { "a.md": "甲", ".kushi/ignore": "" },
      then: ({ local }) => trashHere(local, "a.md"),
      paths: ["a.md"],
      deleted: ["a.md"],
      reason: "moved",
    },
    "a file moved": {
      then: ({ local }) => moveHere(local, "a.md", "b.md"),
      paths: ["a.md", "b.md"],
      reason: "goneHere",
    },
    "a file moved, where it went told of first": {
      then: ({ local }) => moveHere(local, "a.md", "b.md"),
      paths: ["b.md", "a.md"],
      reason: "goneHere",
    },
    "a file moved to where another was deleted": {
      files: { "a.md": "甲", "b.md": "乙" },
      then: async ({ local }) => {
        await trashHere(local, "b.md");
        await moveHere(local, "a.md", "b.md");
      },
      paths: ["b.md", "a.md"],
      reason: "goneHere",
    },
    "a new file holds what a file deleted here held": {
      then: async ({ local }) => {
        await writeHere(local, "a.md", "甲改");
        await trashHere(local, "a.md");
        await writeHere(local, "b.md", "甲");
      },
      paths: ["a.md", "b.md"],
      deleted: ["a.md"],
      reason: "moved",
    },
  };

  test.each(Object.entries(cases))("%s", async (_, each) => {
    const setUp = async (): Promise<World> => {
      const world = await syncedWorld(each.files ?? { "a.md": "甲" }, each.options);
      if (each.paths === undefined) await writeHere(world.local, "a.md", "甲改");
      return (await each.then(world)) ?? world;
    };
    const paths = each.paths ?? ["a.md"];
    const world = await setUp();
    const here = world.local.files();
    const there = await onServer(world.remote);

    const synced = await syncOnly(world, paths, {
      ...each.options,
      ...(each.deleted === undefined ? {} : { deleted: each.deleted }),
    });

    expect(synced.rest).toMatchObject({ error: { _tag: "NeedsFullSync", reason: each.reason } });
    expect(synced).toMatchObject({ state: world.state, sent: [], deleted: [], settled: [] });
    // It touched neither side, so the full sync finds what it would have found.
    expect(world.local.files()).toEqual(here);
    expect(await onServer(world.remote)).toEqual(there);
  });

  test("the server refusing the size, whatever this client's limit", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    await writeHere(world.local, "a.md", "超過上限的一篇筆記");
    const strict = createMemoryServerVault({ files: { "a.md": "甲" } }, { limits: LIMITS });
    const { version } = unwrap(await strict.read(notePath("a.md")));
    const [known] = world.known.values();
    if (known === undefined) return panic("nothing is known");

    const synced = await syncOnly(
      { ...world, known: new Map([["a.md", { ...known, version }]]) },
      ["a.md"],
      { remote: strict },
    );

    expect(synced.rest).toMatchObject({ error: { reason: "tooLarge" } });
    return undefined;
  });

  test("the server failing on the file, which it may have taken all the same", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    await writeHere(world.local, "a.md", "甲改");
    const failing: ServerVault = {
      ...world.remote,
      write: async (...args) => {
        await world.remote.write(...args);
        return err(new ServerFailed(503));
      },
    };

    const synced = await syncOnly(world, ["a.md"], { remote: failing });
    expect(synced.rest).toMatchObject({ error: { reason: "serverFailed" } });

    const { state } = await fullSync(world.local, world.remote, synced.state);
    expect(state.base.files["a.md"]).toBe(world.local.hashOf(notePath("a.md")));
    expect(await onServer(world.remote)).toEqual({ "a.md": "甲改" });
  });
});

test("a file moved keeps its history, the single-file sync tried first", async () => {
  const world = await syncedWorld({ "a.md": "甲", "c.md": "丙" });
  await writeThere(world.remote, "a.md", "甲改");
  const after = await fullSync(world.local, world.remote, world.state);
  const before = unwrap(await world.remote.history(notePath("a.md")));
  await moveHere(world.local, "a.md", "b.md");

  const { state } = await syncOnly({ ...world, ...after }, ["b.md", "a.md"]);
  await fullSync(world.local, world.remote, state);

  expect(before).toHaveLength(2);
  expect(unwrap(await world.remote.history(notePath("b.md")))).toEqual(before);
  expect(unwrap(await world.remote.trash())).toEqual([]);
});

describe("a single-file sync cut short", () => {
  test("a delete not answered is not taken for synced, and the full sync finds it done", async () => {
    const world = await syncedWorld({ "a.md": "甲", "b.md": "乙" });
    await trashHere(world.local, "a.md");
    const cutOff: ServerVault = {
      ...world.remote,
      deleteFile: async (...args) => {
        await world.remote.deleteFile(...args);
        return err(new ServerUnreachable("no answer"));
      },
    };

    const synced = await syncOnly(world, ["a.md"], { remote: cutOff, deleted: ["a.md"] });

    expect(synced.rest).toMatchObject({ error: { _tag: "ServerUnreachable" } });
    expect(synced).toMatchObject({ state: world.state, deleted: [], settled: [] });
    const { state } = await fullSync(world.local, world.remote, synced.state);
    expect(Object.keys(state.base.files)).toEqual(["b.md"]);
    expect(world.local.files()).toEqual({ "b.md": "乙", ".trash/a.md": "甲" });
  });

  test("a write not answered is not taken for synced; tried again, it is found on the server", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    await writeHere(world.local, "a.md", "甲改");
    const cutOff: ServerVault = {
      ...world.remote,
      write: async (...args) => {
        await world.remote.write(...args);
        return err(new ServerUnreachable("no answer"));
      },
    };

    const synced = await syncOnly(world, ["a.md"], { remote: cutOff });

    expect(synced.rest).toMatchObject({ error: { _tag: "ServerUnreachable" } });
    expect(synced).toMatchObject({ state: world.state, sent: [], settled: [] });
    // Even without a full sync, a second try cannot write over anything.
    expect((await syncOnly(world, ["a.md"])).rest).toMatchObject({
      error: { reason: "changedThere" },
    });
    await fullSync(world.local, world.remote, world.state);
    expect(world.local.files()).toEqual({ "a.md": "甲改" });
    expect(await onServer(world.remote)).toEqual({ "a.md": "甲改" });
  });

  test("the files sent before one it is not sure of are kept as synced", async () => {
    const world = await syncedWorld({ "a.md": "甲", "b.md": "乙", "c.md": "丙" });
    for (const raw of ["a.md", "b.md", "c.md"]) await writeHere(world.local, raw, `${raw} 改`);
    await writeThere(world.remote, "b.md", "手機改的");

    const synced = await syncOnly(world, ["a.md", "b.md", "c.md"]);

    expect(synced).toMatchObject({ settled: ["a.md"], sent: [{ path: "a.md" }] });
    expect(synced.rest).toMatchObject({ error: { reason: "changedThere", path: "b.md" } });
    // a.md saved again before the full sync: only this side changed it, so no conflict copy.
    await writeHere(world.local, "a.md", "又改");
    await fullSync(world.local, world.remote, synced.state);
    const after = {
      "a.md": "又改",
      "b.md": "手機改的",
      "b（Kushi 衝突 12-10 09.05）.md": "b.md 改",
      "c.md": "c.md 改",
    };
    expect(world.local.files()).toEqual(after);
    expect(await onServer(world.remote)).toEqual(after);
  });

  test("the folder failing stops it", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    const failed = new LocalFolderFailed("a.md", "in use");
    const local: MemoryLocalFolder = {
      ...world.local,
      read: async (path) => (path === "a.md" ? err(failed) : world.local.read(path)),
    };

    expect((await syncOnly({ ...world, local }, ["a.md"])).rest).toEqual(err(failed));
  });

  test("a file saved again while it is sent is not said to be synced as it is now", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    await writeHere(world.local, "a.md", "第一版");
    const first = world.local.hashOf(notePath("a.md"));
    const slow: ServerVault = {
      ...world.remote,
      write: async (...args) => {
        await writeHere(world.local, "a.md", "第二版");
        return world.remote.write(...args);
      },
    };

    const { state, sent } = await syncOnly(world, ["a.md"], { remote: slow });

    expect(state.base.files["a.md"]).toBe(first);
    const known = new Map<string, ServerFile>(sent.map((file) => [file.path, file]));
    expect((await syncOnly({ ...world, state, known }, ["a.md"])).rest).toEqual(ok(undefined));
    expect(await onServer(world.remote)).toEqual({ "a.md": "第二版" });
  });
});

test("whatever changed on either side, going by the single files first ends as a full sync alone does", async () => {
  const names = ["a.md", "b.md", "工作/c.md", "d.png"];
  const change = fc.record({
    raw: fc.constantFrom(...names, "new.md"),
    where: fc.constantFrom("here", "there", "trashedHere", "deletedHere", "deletedThere"),
    text: fc.constantFrom("一", "二", "三"),
  });
  await fc.assert(
    fc.asyncProperty(fc.array(change, { maxLength: 6 }), async (changes) => {
      const setUp = async () => {
        const world = await syncedWorld(Object.fromEntries(names.map((raw) => [raw, "原本"])));
        for (const { raw, where, text } of changes) {
          const path = notePath(raw);
          const hash = world.local.hashOf(path);
          const there = await world.remote.read(path);
          if (where === "here") await writeHere(world.local, raw, text);
          else if (where === "trashedHere") {
            // As Kushi does, a number in the name where the trash has one by it already.
            let to = inTrash(raw);
            for (let number = 2; world.local.hashOf(to) !== undefined; number += 1) {
              to = inTrash(`${number} ${raw}`);
            }
            if (hash !== undefined) unwrap(await world.local.rename(path, to, hash));
          } else if (where === "deletedHere") {
            if (hash !== undefined) unwrap(await world.local.deleteFile(path, hash));
          } else if (there._tag === "Err") continue;
          else if (where === "there") await writeThere(world.remote, raw, text);
          else unwrap(await world.remote.deleteFile(path, there.value.version));
        }
        return world;
      };
      const dirty = changes.flatMap(({ raw, where }) =>
        where === "there" || where === "deletedThere" ? [] : [raw],
      );
      // Those whose last change was Kushi deleting them.
      const last = new Map(
        changes.flatMap(({ raw, where }) => (dirty.includes(raw) ? [[raw, where] as const] : [])),
      );
      const deleted = [...last].flatMap(([raw, where]) => (where === "trashedHere" ? [raw] : []));
      const one = await setUp();
      const full = await setUp();

      const single = await syncOnly(one, dirty, { deleted });
      const ended = await fullSync(one.local, one.remote, single.state);
      const { state } = await fullSync(full.local, full.remote, full.state);

      // Certain of every file, and nothing else to take in: it did all a full sync does.
      const elsewhere = changes.some(({ where }) => where === "there" || where === "deletedThere");
      const didAll = single.rest._tag === "Ok" && !elsewhere;
      expect(localStateText(didAll ? single.state : state)).toBe(localStateText(state));
      expect(one.local.files()).toEqual(full.local.files());
      expect(await onServer(one.remote)).toEqual(await onServer(full.remote));
      // Only where the change log was differs: the first went on after more changes.
      expect({ ...ended.state, cursor: "" }).toEqual({ ...state, cursor: "" });
    }),
  );
});

describe("what a push tells of the versions on the server", () => {
  const push = (version: string, hash: string) =>
    ({ type: "write", path: notePath("a.md"), version, hash, reason: "edit" }) as const;
  const base = { files: { "a.md": "h2" }, folders: [] };
  const knowing = (version: string, hash: string) =>
    new Map([["a.md", { path: notePath("a.md"), version, hash }]]);

  test("the version of what another tab synced", () => {
    const known = knowing("v1", "h1");
    learnFrom(known, base, push("v2", "h2"));
    expect(known).toEqual(knowing("v2", "h2"));
  });

  test("nothing, of a version that is not what both sides hold", () => {
    const known = knowing("v2", "h2");
    learnFrom(known, base, push("v1", "h1"));
    expect(known).toEqual(knowing("v2", "h2"));
  });

  test("nothing, late, of an earlier save with the same content", () => {
    const known = knowing("v3", "h2");
    learnFrom(known, base, push("v1", "h2"));
    expect(known).toEqual(knowing("v3", "h2"));
  });
});
