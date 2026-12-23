import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import type { NotePath } from "../core/vault/index.ts";
import { notePath } from "../core/vault/vault-contract.ts";
import { err, ok, panic, type Result } from "../lib/result/index.ts";
import { decodeUtf8, encodeUtf8 } from "../lib/utf8/index.ts";
import type { SizeLimits } from "./limits.ts";
import { LocalFolderFailed } from "./local-folder.ts";
import { EMPTY_LOCAL_SYNC_STATE, type LocalSyncState } from "./local-state.ts";
import { createMemoryLocalFolder, type MemoryLocalFolder } from "./memory-local-folder.ts";
import { createMemoryServerVault, type MemoryServerVault } from "./memory-server.ts";
import { type ServerFile, syncMirror } from "./mirror.ts";
import { type Changes, ServerFailed, ServerUnreachable, type ServerVault } from "./protocol.ts";
import { receiveChanges } from "./receive-changes.ts";

const AT = new Date(2026, 11, 10, 9, 5);

const unwrap = <T>(result: Result<T, unknown>): T =>
  result._tag === "Ok" ? result.value : panic("expected Ok", result.error);

/** A server whose time goes on by a second with each `tick`. */
type Remote = MemoryServerVault & { readonly tick: () => void };

type World = {
  readonly local: MemoryLocalFolder;
  readonly remote: Remote;
  readonly state: LocalSyncState;
  readonly known: ReadonlyMap<string, ServerFile>;
};

type WorldOptions = { readonly caseSensitive?: boolean; readonly limits?: SizeLimits };

/** `world` once synced in full. */
const fullSync = async (
  world: Pick<World, "local" | "remote" | "state">,
  options: WorldOptions = {},
): Promise<World> => {
  const { local, remote, state } = world;
  const report = unwrap(await syncMirror({ local, remote, ...state, now: () => AT, ...options }));
  const { cursor, base, skipped, reports, unsentConflictCopies, modifiedAt, known } = report;
  return {
    local,
    remote,
    state: { cursor, base, skipped, reports, unsentConflictCopies, modifiedAt },
    known,
  };
};

/** A folder and a vault holding `files`, synced in full once; each write there is a second later. */
const syncedWorld = (
  files: Readonly<Record<string, string>>,
  options: WorldOptions = {},
): Promise<World> => {
  let time = 1000;
  const remote = {
    ...createMemoryServerVault({ files }, { now: () => time }),
    tick: () => {
      time += 1000;
    },
  };
  const local = createMemoryLocalFolder({}, options);
  return fullSync({ local, remote, state: EMPTY_LOCAL_SYNC_STATE }, options);
};

const writeHere = async (local: MemoryLocalFolder, raw: string, text: string) =>
  unwrap(await local.write(notePath(raw), encodeUtf8(text), local.hashOf(notePath(raw))));
const deleteHere = async (local: MemoryLocalFolder, raw: string) =>
  unwrap(await local.deleteFile(notePath(raw), local.hashOf(notePath(raw)) ?? ""));

/** `local` as a disk that ignores case has it: a name finds the file spelled otherwise. */
const foldingCase = (local: MemoryLocalFolder): MemoryLocalFolder => {
  const at = (path: NotePath): NotePath => {
    const lower = path.toLowerCase();
    const there = Object.keys(local.files()).find((raw) => raw.toLowerCase() === lower);
    return there === undefined ? path : notePath(there);
  };
  return {
    ...local,
    hashOf: (path) => local.hashOf(at(path)),
    read: (path) => local.read(at(path)),
    write: (path, ...rest) => local.write(at(path), ...rest),
    deleteFile: (path, expected) => local.deleteFile(at(path), expected),
  };
};

/** Writes `text` at `raw` on the server as another device: over the file there, or a new one. */
const writeThere = async (remote: Remote, raw: string, text: string) => {
  remote.tick();
  const phone = remote.asDevice("手機");
  const there = await remote.read(notePath(raw));
  unwrap(
    there._tag === "Ok"
      ? await phone.write(notePath(raw), encodeUtf8(text), there.value.version)
      : await phone.create(notePath(raw), encodeUtf8(text)),
  );
};
const deleteThere = async (remote: MemoryServerVault, raw: string) => {
  const { version } = unwrap(await remote.read(notePath(raw)));
  unwrap(await remote.asDevice("手機").deleteFile(notePath(raw), version));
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

/** What the server pushes of what happened since `world`'s last sync. */
const pushedTo = async ({ remote, state }: World): Promise<Changes> =>
  unwrap(await remote.changesSince(state.cursor ?? panic("never synced")));

/** Has `world` take in `changes`, all since its last sync by default, which may list neither side. */
const receive = async (
  world: World,
  options: { readonly changes?: Changes; readonly remote?: ServerVault } = {},
) => {
  const known = new Map(world.known);
  const changes = options.changes ?? (await pushedTo(world));
  const received = await receiveChanges({
    local: { ...world.local, list: async () => panic("the folder was listed") },
    remote: {
      ...(options.remote ?? world.remote),
      list: async () => panic("the server was listed"),
    },
    state: world.state,
    known,
    changes,
  });
  return { ...received, known };
};

/** A sync state but for where the change log was: only a full sync moves that. */
const withoutCursor = (state: LocalSyncState) => ({ ...state, cursor: "" });

describe("taking in only the files other devices changed (單檔同步)", () => {
  const FILES = { "a.md": "甲", "工作/b.md": "乙", "c.md": "丙" };
  const kinds: Readonly<Record<string, (remote: Remote) => Promise<void>>> = {
    "a file modified": (remote) => writeThere(remote, "工作/b.md", "乙改"),
    "a new file": (remote) => writeThere(remote, "工作/新.md", "新"),
    "a file deleted, the last in its folder": (remote) => deleteThere(remote, "工作/b.md"),
  };
  test.each(Object.entries(kinds))(
    "%s leaves the same files and sync state as a full sync",
    async (_, change) => {
      const one = await syncedWorld(FILES);
      const full = await syncedWorld(FILES);
      await change(one.remote);
      await change(full.remote);

      const received = await receive(one);
      const { state, known } = await fullSync(full);

      expect(received.rest).toEqual(ok(undefined));
      expect(received.received).toHaveLength(1);
      expect(one.local.files()).toEqual(full.local.files());
      expect(unwrap(await one.local.list())).toEqual(unwrap(await full.local.list()));
      expect(JSON.stringify(withoutCursor(received.state))).toBe(
        JSON.stringify(withoutCursor(state)),
      );
      expect(received.known).toEqual(known);
    },
  );
});

describe("what the server has now counts, not what the push says", () => {
  test("two versions pushed one by one: the first brings the newest, with its time", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    await writeThere(world.remote, "a.md", "一");
    const first = await pushedTo(world);
    await writeThere(world.remote, "a.md", "二");

    const received = await receive(world, { changes: first });

    expect(received.rest).toEqual(ok(undefined));
    expect(world.local.files()).toEqual({ "a.md": "二" });
    const full = await fullSync(world);
    expect(withoutCursor(received.state)).toEqual(withoutCursor(full.state));
    // The second then finds it there already.
    const again = await receive({ ...world, state: received.state, known: received.known });
    expect(again).toMatchObject({ received: [], rest: ok(undefined) });
  });

  test("a deletion pushed late, the file made again since, does not delete it", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    await deleteThere(world.remote, "a.md");
    const deletion = await pushedTo(world);
    await writeThere(world.remote, "a.md", "又有了");

    expect((await receive(world, { changes: deletion })).rest).toEqual(ok(undefined));
    expect(world.local.files()).toEqual({ "a.md": "又有了" });
  });

  test("a file saved again as it was keeps its content, with the new time", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    await writeThere(world.remote, "a.md", "甲");

    const received = await receive(world);

    const full = await fullSync(world);
    expect(received.received).toEqual(["a.md"]);
    expect(withoutCursor(received.state)).toEqual(withoutCursor(full.state));
    expect(received.known).toEqual(full.known);
  });

  test("a change the folder has already is passed over, even when nothing else is certain", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    await writeThere(world.remote, "a.md", "一");
    const changes = await pushedTo(world);
    const synced = await fullSync(world);
    const state = { ...synced.state, unsentConflictCopies: { "b（衝突）.md": "a.md" } };

    expect(await receive({ ...synced, state }, { changes })).toMatchObject({
      state,
      received: [],
      rest: ok(undefined),
    });
  });

  test("a file the rules exclude is left out, as by a full sync", async () => {
    const world = await syncedWorld({ "a.md": "甲", ".kushi/ignore": "草稿/\n" });
    const phone = world.remote.asDevice("手機");
    unwrap(await phone.createFolder(notePath("草稿")));
    const { cursor } = unwrap(await world.remote.list());
    await writeThere(world.remote, "草稿/b.md", "乙");
    const changes = unwrap(await world.remote.changesSince(cursor));

    expect(await receive(world, { changes })).toMatchObject({
      state: world.state,
      received: [],
      rest: ok(undefined),
    });
    expect(Object.keys(world.local.files())).not.toContain("草稿/b.md");
  });

  test("a name the server holds in NFD is one file here", async () => {
    const nfd = "caf\u00e9.md".normalize("NFD");
    const world = await syncedWorld({ [nfd]: "v0" });
    await writeThere(world.remote, nfd, "v1");

    expect((await receive(world)).rest).toEqual(ok(undefined));
    expect(world.local.files()).toEqual({ "caf\u00e9.md": "v1" });
  });
});

describe("what receiving leaves to a full sync (退回完整同步)", () => {
  type Case = {
    readonly files?: Readonly<Record<string, string>>;
    readonly options?: WorldOptions;
    /** What happens after the first sync; gives the world as it then is. */
    readonly then: (world: World) => Promise<World | void>;
    readonly reason: string;
  };
  const LIMITS: SizeLimits = { note: 10, attachment: 10, unhashedUpload: 10 };
  const edit = ({ remote }: World) => writeThere(remote, "a.md", "手機改的");
  const cases: Readonly<Record<string, Case>> = {
    "nothing is known of what both sides held": {
      then: async (world) => {
        await edit(world);
        return { ...world, state: { ...world.state, base: { files: {}, folders: [] } } };
      },
      reason: "changedHere",
    },
    "both sides changed the file": {
      then: async (world) => {
        await edit(world);
        await writeHere(world.local, "a.md", "這裡改的");
      },
      reason: "changedHere",
    },
    "changed there, deleted here": {
      then: async (world) => {
        await edit(world);
        await deleteHere(world.local, "a.md");
      },
      reason: "changedHere",
    },
    "deleted there, changed here": {
      then: async ({ local, remote }) => {
        await deleteThere(remote, "a.md");
        await writeHere(local, "a.md", "這裡改的");
      },
      reason: "changedHere",
    },
    "a new file whose path an unsynced file has here": {
      then: async ({ local, remote }) => {
        await writeThere(remote, "b.md", "手機的");
        await writeHere(local, "b.md", "這裡的");
      },
      reason: "changedHere",
    },
    "a new file whose path a folder has here": {
      then: async ({ local, remote }) => {
        await writeThere(remote, "b.md", "手機的");
        unwrap(await local.createFolder(notePath("b.md")));
      },
      reason: "changedHere",
    },
    "a new file in a folder that is a file here now": {
      files: { "a.md": "甲", "工作/b.md": "乙" },
      then: async ({ local, remote }) => {
        await writeThere(remote, "工作/c.md", "丙");
        await deleteHere(local, "工作/b.md");
        unwrap(await local.deleteFolder(notePath("工作")));
        await writeHere(local, "工作", "檔案");
      },
      reason: "cannotHold",
    },
    "a new file in a new folder": {
      then: ({ remote }) => writeThere(remote, "新/b.md", "乙"),
      reason: "otherChange",
    },
    "a file moved, after another was modified": {
      files: { "a.md": "甲", "b.md": "乙" },
      then: async (world) => {
        await edit(world);
        const to = notePath("c.md");
        unwrap(await world.remote.move(notePath("b.md"), to, { links: "rewrite" }));
      },
      reason: "otherChange",
    },
    "a folder moved": {
      files: { "工作/b.md": "乙" },
      then: async ({ remote }) => {
        unwrap(await remote.move(notePath("工作"), notePath("生活"), { links: "rewrite" }));
      },
      reason: "otherChange",
    },
    "a folder deleted": {
      files: { "工作/b.md": "乙", "a.md": "甲" },
      then: async ({ remote }) => {
        await deleteThere(remote, "工作/b.md");
        unwrap(await remote.deleteFolder(notePath("工作")));
      },
      reason: "otherChange",
    },
    ".kushi/ignore changed there": {
      files: { "a.md": "甲", ".kushi/ignore": "" },
      then: ({ remote }) => writeThere(remote, ".kushi/ignore", "a.md\n"),
      reason: "rulesChanged",
    },
    ".kushi/ignore changed here": {
      files: { "a.md": "甲", ".kushi/ignore": "" },
      then: async (world) => {
        await edit(world);
        await writeHere(world.local, ".kushi/ignore", "a.md\n");
      },
      reason: "rulesChanged",
    },
    "another file has the same name but for case, and the folder cannot hold both": {
      options: { caseSensitive: false },
      then: ({ remote }) => writeThere(remote, "A.md", "大寫"),
      reason: "caseClash",
    },
    "the file was left unsynced before": {
      options: { limits: LIMITS },
      then: async (world) => {
        await writeHere(world.local, "a.md", "超過上限的一篇筆記");
        const after = await fullSync(world, { limits: LIMITS });
        await edit(world);
        return after;
      },
      reason: "leftBefore",
    },
    "a conflict copy is still to be sent": {
      then: async (world) => {
        await edit(world);
        await writeHere(world.local, "b（衝突）.md", "乙");
        const unsentConflictCopies = { "b（衝突）.md": "a.md" };
        return { ...world, state: { ...world.state, unsentConflictCopies } };
      },
      reason: "unsentConflictCopy",
    },
    "deleted, and what the server had there is not known": {
      then: async (world) => {
        await deleteThere(world.remote, "a.md");
        return { ...world, known: new Map() };
      },
      reason: "unknownVersion",
    },
  };

  test.each(Object.entries(cases))("%s", async (_, each) => {
    const setUp = async () => {
      const world = await syncedWorld(each.files ?? { "a.md": "甲" }, each.options);
      return (await each.then(world)) ?? world;
    };
    const world = await setUp();
    const here = world.local.files();
    const there = await onServer(world.remote);

    const received = await receive(world);

    expect(received.rest).toMatchObject({ error: { _tag: "NeedsFullSync", reason: each.reason } });
    expect(received).toMatchObject({ state: world.state, received: [] });
    // It touched neither side, so the full sync finds what it would have found.
    expect(world.local.files()).toEqual(here);
    expect(await onServer(world.remote)).toEqual(there);
  });

  test("never synced", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    await edit(world);
    const changes = await pushedTo(world);

    const received = await receive({ ...world, state: EMPTY_LOCAL_SYNC_STATE }, { changes });

    expect(received.rest).toMatchObject({ error: { reason: "neverSynced" } });
    expect(world.local.files()).toEqual({ "a.md": "甲" });
  });

  test("written there, and gone by the time it is read", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    await edit(world);
    const changes = await pushedTo(world);
    await deleteThere(world.remote, "a.md");

    expect((await receive(world, { changes })).rest).toMatchObject({
      error: { reason: "changedThere" },
    });
    expect(world.local.files()).toEqual({ "a.md": "甲" });
  });

  test("one of the server's two spellings of a name deleted, the other still there", async () => {
    const nfd = "caf\u00e9.md".normalize("NFD");
    const world = await syncedWorld({ [nfd]: "v0", "caf\u00e9.md": "v0" });
    const [kept] = [...world.known.values()].map((file) => file.path);
    await deleteThere(world.remote, kept === nfd ? "caf\u00e9.md" : nfd);

    expect((await receive(world)).rest).toMatchObject({ error: { reason: "caseClash" } });
    expect(world.local.files()).toEqual({ "caf\u00e9.md": "v0" });
  });

  test("a time the server does not tell", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    await edit(world);
    const { changes, cursor } = await pushedTo(world);
    const timeless = changes.map((change) => {
      if (change.type !== "write") return change;
      const { modifiedAt: _, ...rest } = change;
      return rest;
    });
    const remote: ServerVault = {
      ...world.remote,
      changesSince: async () => err(new ServerUnreachable("offline")),
    };

    const received = await receive(world, { changes: { changes: timeless, cursor }, remote });

    expect(received.rest).toMatchObject({ error: { reason: "unknownTime" } });
    expect(world.local.files()).toEqual({ "a.md": "甲" });
  });

  test.each([
    [new ServerFailed(503), { _tag: "NeedsFullSync", reason: "serverFailed" }],
    [new ServerUnreachable("offline"), { _tag: "ServerUnreachable" }],
  ])("the server failing to give the file", async (failure, error) => {
    const world = await syncedWorld({ "a.md": "甲" });
    await edit(world);

    const received = await receive(world, {
      remote: { ...world.remote, read: async () => err(failure) },
    });

    expect(received).toMatchObject({ state: world.state, received: [], rest: { error } });
  });
});

describe("the folder changing under it", () => {
  /** `world` whose folder another program writes `text` to a.md of, once its content is on the way. */
  const changedOnTheWay = (world: World, text: string): ServerVault => ({
    ...world.remote,
    read: async (path) => {
      const read = await world.remote.read(path);
      if (path === "a.md") await writeHere(world.local, "a.md", text);
      return read;
    },
  });

  test("a file changed here right before the write is not written over; both are kept", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    await writeThere(world.remote, "a.md", "手機改的");

    const received = await receive(world, { remote: changedOnTheWay(world, "Obsidian 改的") });

    expect(received.rest).toMatchObject({ error: { reason: "changedHere" } });
    expect(world.local.files()).toEqual({ "a.md": "Obsidian 改的" });
    await fullSync({ ...world, state: received.state });
    const both = { "a.md": "手機改的", "a（Kushi 衝突 12-10 09.05）.md": "Obsidian 改的" };
    expect(world.local.files()).toEqual(both);
    expect(await onServer(world.remote)).toEqual(both);
  });

  test("a file changed here right before it is deleted is not deleted", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    await deleteThere(world.remote, "a.md");

    const received = await receive(world, { remote: changedOnTheWay(world, "Obsidian 改的") });

    expect(received.rest).toMatchObject({ error: { reason: "changedHere" } });
    await fullSync({ ...world, state: received.state });
    expect(world.local.files()).toEqual({ "a.md": "Obsidian 改的" });
    expect(await onServer(world.remote)).toEqual({ "a.md": "Obsidian 改的" });
  });

  test("the same change made here too is no conflict", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    await writeThere(world.remote, "a.md", "一樣");
    await writeHere(world.local, "a.md", "一樣");

    const received = await receive(world);

    expect(received.rest).toEqual(ok(undefined));
    const full = await fullSync(world);
    expect(withoutCursor(received.state)).toEqual(withoutCursor(full.state));
  });

  test.each([
    ["not synced yet", {}],
    ["excluded by the rules", { ".kushi/ignore": "Foo.md\n" }],
  ])(
    "a file here named alike but for case, %s, is not taken for the new one, though the content is the same",
    async (_, rules) => {
      const setUp = async () => {
        const world = await syncedWorld({ "a.md": "甲", ...rules }, { caseSensitive: false });
        await writeHere(world.local, "Foo.md", "一樣");
        await writeThere(world.remote, "foo.md", "一樣");
        return { ...world, local: foldingCase(world.local) };
      };
      const one = await setUp();
      const full = await setUp();

      const received = await receive(one);
      const ended = await fullSync({ ...one, state: received.state });
      const { state } = await fullSync(full);

      expect(received).toMatchObject({ received: [], rest: { error: { reason: "changedHere" } } });
      expect(withoutCursor(ended.state)).toEqual(withoutCursor(state));
      expect(one.local.files()).toEqual(full.local.files());
      expect(await onServer(one.remote)).toEqual(await onServer(full.remote));
      expect(await onServer(one.remote)).toMatchObject({ "foo.md": "一樣" });
    },
  );

  test("those taken in before one it is not sure of are kept as synced", async () => {
    const world = await syncedWorld({ "a.md": "甲", "b.md": "乙", "c.md": "丙" });
    for (const raw of ["a.md", "b.md", "c.md"]) await writeThere(world.remote, raw, `${raw} 手機`);
    await writeHere(world.local, "b.md", "這裡改的");

    const received = await receive(world);

    expect(received.received).toEqual(["a.md"]);
    expect(received.rest).toMatchObject({ error: { reason: "changedHere", path: "b.md" } });
    // a.md changed here before the full sync: only this side changed it, so no conflict copy.
    await writeHere(world.local, "a.md", "又改");
    await fullSync({ ...world, state: received.state });
    expect(world.local.files()).toEqual({
      "a.md": "又改",
      "b.md": "b.md 手機",
      "b（Kushi 衝突 12-10 09.05）.md": "這裡改的",
      "c.md": "c.md 手機",
    });
  });

  test("the folder failing stops it", async () => {
    const world = await syncedWorld({ "a.md": "甲" });
    await writeThere(world.remote, "a.md", "手機改的");
    const failed = new LocalFolderFailed("a.md", "in use");
    const local: MemoryLocalFolder = { ...world.local, write: async () => err(failed) };

    expect(await receive({ ...world, local })).toMatchObject({
      state: world.state,
      received: [],
      rest: err(failed),
    });
  });
});

test("whatever changed on either side, receiving first ends as a full sync alone does", async () => {
  const names = ["a.md", "b.md", "工作/c.md", "d.png"];
  const change = fc.record({
    raw: fc.constantFrom(...names, "new.md", "新/e.md"),
    where: fc.constantFrom("here", "there", "there", "deletedHere", "deletedThere"),
    text: fc.constantFrom("原本", "一", "二"),
  });
  let alone = 0;
  await fc.assert(
    fc.asyncProperty(fc.array(change, { maxLength: 6 }), async (changes) => {
      const setUp = async () => {
        const world = await syncedWorld(Object.fromEntries(names.map((raw) => [raw, "原本"])));
        for (const { raw, where, text } of changes) {
          const there = await world.remote.read(notePath(raw));
          if (where === "here") await writeHere(world.local, raw, text);
          else if (where === "there") await writeThere(world.remote, raw, text);
          else if (where === "deletedHere") await deleteHere(world.local, raw);
          else if (there._tag === "Ok") await deleteThere(world.remote, raw);
        }
        return world;
      };
      const one = await setUp();
      const full = await setUp();

      const received = await receive(one);
      const { state } = await fullSync(full);
      // Nothing changed here is left to send: it did all a full sync does.
      const didAll =
        received.rest._tag === "Ok" &&
        changes.every(({ where }) => where === "there" || where === "deletedThere");
      if (didAll) alone += 1;
      expect(withoutCursor(didAll ? received.state : state)).toEqual(withoutCursor(state));
      expect(didAll ? one.local.files() : full.local.files()).toEqual(full.local.files());
      const ended = await fullSync({ ...one, state: received.state });

      expect(withoutCursor(ended.state)).toEqual(withoutCursor(state));
      expect(one.local.files()).toEqual(full.local.files());
      expect(await onServer(one.remote)).toEqual(await onServer(full.remote));
    }),
  );
  expect(alone).toBeGreaterThan(0);
});
