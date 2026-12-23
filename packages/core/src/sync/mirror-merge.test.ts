// What a sync does when both sides changed the tasks file (任務庫): it is
// merged, where any other file would get a conflict copy (衝突副本).
import { describe, expect, test } from "vitest";
import { taskStorePath } from "../core/tasks/index.ts";
import { err, panic } from "../lib/result/index.ts";
import { encodeUtf8 } from "../lib/utf8/index.ts";
import { LocalFolderFailed } from "./local-folder.ts";
import type { MemoryLocalFolder } from "./memory-local-folder.ts";
import { type MirrorReport, syncMirror } from "./mirror.ts";
import { ServerFailed, ServerUnreachable, type ServerVault } from "./protocol.ts";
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
import { syncFiles } from "./sync-files.ts";
import {
  edited,
  editHere,
  editThere,
  TASKS,
  type TasksEdit,
  tasksHere,
  tasksIn,
  tasksThere,
} from "./tasks-file-testing.ts";

const COPY = ".kushi/tasks（Kushi 衝突 12-10 09.05）.json";

const add = (task: string, title: string, minute: number): TasksEdit => ({
  task,
  changeId: `made-${task}`,
  set: { title },
  minute,
});
const hotel = edited(undefined, add("t-1", "訂旅館", 0));
const tickets = add("t-2", "買票", 10);
const packing = add("t-3", "打包", 20);
const washing = add("t-4", "洗衣服", 30);

const sync = async (world: World, over: Partial<World> = {}): Promise<MirrorReport> => {
  const { local, remote, state } = { ...world, ...over };
  return unwrap(
    await syncMirror({ local, remote, ...state, now: () => new Date(2026, 11, 10, 9, 5) }),
  );
};

/** Both sides hold the same tasks file, with `tasks`, and no other but `others`. */
const expectBoth = async (world: World, tasks: readonly string[], others: object = {}) => {
  const here = await tasksHere(world.local);
  expect(tasksIn(here)).toEqual(tasks);
  expect(world.local.files()).toEqual({ [taskStorePath]: here, ...others });
  expect(await onServer(world.remote)).toEqual({
    ".kushi": "(folder)",
    [taskStorePath]: here,
    ...others,
  });
};

/** What another sync does, and whether it leaves both sides as they were. */
const syncedAgain = async (world: World) => {
  const held = async () => [world.local.files(), await versionsOn(world.remote)];
  const before = await held();
  const { uploaded, downloaded, conflictCopies, skipped } = await sync(world);
  const same = JSON.stringify(await held()) === JSON.stringify(before);
  return { did: [...uploaded, ...downloaded, ...conflictCopies, ...skipped], same };
};
const NOTHING = { did: [], same: true };
const versionsOn = async (remote: ServerVault) =>
  unwrap(await remote.list()).entries.flatMap((entry) =>
    entry.kind === "file" ? [[entry.path, entry.version]] : [],
  );

/** A folder and a vault in sync, then a task added on each side: 買票 here, 打包 there. */
const bothChanged = async (): Promise<World> => {
  const world = await syncedWorld({ [taskStorePath]: hotel });
  await editHere(world.local, tickets);
  await editThere(world.remote.asDevice("手機"), packing);
  return world;
};

describe("the tasks file changed on both sides", () => {
  test("is merged onto both, with no conflict copy, and is in sync from then on", async () => {
    const world = await bothChanged();

    const report = await sync(world);

    await expectBoth(world, ["訂旅館", "買票", "打包"]);
    expect(report).toMatchObject({
      uploaded: [taskStorePath],
      downloaded: [taskStorePath],
      conflictCopies: [],
      skipped: [],
      unsynced: [],
    });
    const problems = unwrap(await world.remote.activity({ problems: true }));
    expect(problems.entries).toEqual([]);
    expect(await syncedAgain({ ...world, state: { ...world.state, ...report } })).toEqual(NOTHING);
  });

  test("is merged too when both sides made it first", async () => {
    const world = await syncedWorld({});
    await editHere(world.local, tickets);
    await editThere(world.remote.asDevice("手機"), packing);

    const next = await fullSync(world);

    await expectBoth(world, ["買票", "打包"]);
    expect(await syncedAgain(next)).toEqual(NOTHING);
  });

  test("is written only where changes are missing", async () => {
    const world = await syncedWorld({ [taskStorePath]: hotel });
    await editHere(world.local, tickets);
    await editThere(world.remote, tickets);
    await editThere(world.remote, packing);
    const before = await versionsOn(world.remote);

    const report = await sync(world);

    await expectBoth(world, ["訂旅館", "買票", "打包"]);
    expect([report.uploaded, report.downloaded]).toEqual([[], [taskStorePath]]);
    expect(await versionsOn(world.remote)).toEqual(before);
  });

  test.each(["here", "there"])("deleted %s, the side that changed it wins", async (where) => {
    const world = await syncedWorld({ [taskStorePath]: hotel });
    if (where === "here") {
      await deleteHere(world.local, taskStorePath);
      await editThere(world.remote, packing);
    } else {
      await deleteThere(world.remote, taskStorePath);
      await editHere(world.local, packing);
    }

    const next = await fullSync(world);

    await expectBoth(world, ["訂旅館", "打包"]);
    expect(await syncedAgain(next)).toEqual(NOTHING);
  });
});

describe("a tasks file that cannot be merged", () => {
  const newer = JSON.stringify({ version: 99, tasks: [] });
  test.each([
    ["not readable here", "{ 壞了", undefined],
    ["not readable there", undefined, "{ 壞了"],
    ["of a newer version here", newer, undefined],
    ["of a newer version there", undefined, newer],
  ])("%s, is left as it is and the one here goes to a conflict copy", async (_, here, there) => {
    const world = await syncedWorld({ [taskStorePath]: hotel });
    const mine = here ?? edited(hotel, tickets);
    const theirs = there ?? edited(hotel, packing);
    await writeHere(world.local, taskStorePath, mine);
    await writeThere(world.remote, taskStorePath, theirs);

    const next = await fullSync(world);

    const expected = { [taskStorePath]: theirs, [COPY]: mine };
    expect(world.local.files()).toEqual(expected);
    expect(await onServer(world.remote)).toEqual({ ".kushi": "(folder)", ...expected });
    expect(await syncedAgain(next)).toEqual(NOTHING);
  });

  test("not UTF-8 here, goes to a conflict copy", async () => {
    const world = await bothChanged();
    const bytes = new Uint8Array([0xff, 0xfe, 0x00]);
    unwrap(await world.local.write(TASKS, bytes, world.local.hashOf(TASKS)));

    const report = await sync(world);

    expect(report.conflictCopies).toEqual([COPY]);
    expect(tasksIn(await tasksHere(world.local))).toEqual(["訂旅館", "打包"]);
  });
});

describe("a merge that is disturbed", () => {
  /** `remote`, where `disturb` runs once, before the first call of `name`. */
  const before = (
    remote: World["remote"],
    name: "read" | "write",
    disturb: () => Promise<void>,
  ): World["remote"] => {
    let due = true;
    const calling = async (called: typeof name) => {
      if (!due || called !== name) return;
      due = false;
      await disturb();
    };
    return {
      ...remote,
      read: async (...args) => {
        await calling("read");
        return remote.read(...args);
      },
      write: async (...args) => {
        await calling("write");
        return remote.write(...args);
      },
    };
  };

  test("by a change here right before it is written there takes that in too", async () => {
    const world = await bothChanged();
    const remote = before(world.remote, "write", () => editHere(world.local, washing));

    const next = await fullSync({ ...world, remote });

    await expectBoth(world, ["訂旅館", "買票", "打包", "洗衣服"]);
    expect(await syncedAgain({ ...next, remote: world.remote })).toEqual(NOTHING);
  });

  test("by a change there right before it is written there takes that in too", async () => {
    const world = await bothChanged();
    const remote = before(world.remote, "write", () => editThere(world.remote, washing));

    const next = await fullSync({ ...world, remote });

    await expectBoth(world, ["訂旅館", "買票", "打包", "洗衣服"]);
    expect(await syncedAgain({ ...next, remote: world.remote })).toEqual(NOTHING);
  });

  test("by a change here while another device's comes down is merged with it", async () => {
    const world = await syncedWorld({ [taskStorePath]: hotel });
    await editThere(world.remote, packing);
    const remote = before(world.remote, "read", () => editHere(world.local, tickets));

    const next = await fullSync({ ...world, remote });

    await expectBoth(world, ["訂旅館", "買票", "打包"]);
    expect(await syncedAgain({ ...next, remote: world.remote })).toEqual(NOTHING);
  });

  test("again and again, is left to the next sync, with nothing lost", async () => {
    const world = await bothChanged();
    let count = 0;
    const remote = {
      ...world.remote,
      write: async (...args: Parameters<ServerVault["write"]>) => {
        count += 1;
        await editThere(world.remote, add(`t-x${count}`, `插隊${count}`, 40 + count));
        return world.remote.write(...args);
      },
    };

    const report = await sync(world, { remote });

    expect(report.skipped).toEqual([{ path: taskStorePath, reason: "changedDuringSync" }]);
    expect(report.conflictCopies).toEqual([]);
    const next = await fullSync({ ...world, state: { ...world.state, ...report } });
    const others = Array.from({ length: count }, (_, index) => `插隊${index + 1}`);
    await expectBoth(world, ["訂旅館", "買票", "打包", ...others]);
    expect(await syncedAgain(next)).toEqual(NOTHING);
  });

  test("by the file going away there is left to the next sync, which puts it back", async () => {
    const world = await bothChanged();
    const remote = before(world.remote, "read", () => deleteThere(world.remote, taskStorePath));

    const report = await sync(world, { remote });

    expect(report.skipped).toEqual([{ path: taskStorePath, reason: "changedDuringSync" }]);
    await fullSync({ ...world, state: { ...world.state, ...report } });
    await expectBoth(world, ["訂旅館", "買票"]);
  });

  test("by the server failing on it changes nothing here, and the next sync merges it", async () => {
    const world = await bothChanged();
    const mine = world.local.files();
    const remote = { ...world.remote, write: async () => err(new ServerFailed(503)) };

    const report = await sync(world, { remote });

    expect(world.local.files()).toEqual(mine);
    expect(report.unsynced).toEqual([
      { path: taskStorePath, reason: { _tag: "ServerFailed", status: 503 } },
    ]);
    const next = await fullSync({ ...world, state: { ...world.state, ...report } });
    await expectBoth(world, ["訂旅館", "買票", "打包"]);
    expect(await syncedAgain(next)).toEqual(NOTHING);
  });

  /** The sync stopped with the merged file on the server only, and nothing it did kept in the folder. */
  const stoppedHalfway: Record<string, (world: World) => Partial<World>> = {
    "the answer lost": ({ remote }) => ({
      remote: {
        ...remote,
        write: async (...args) => {
          await remote.write(...args);
          return err(new ServerUnreachable("connection lost"));
        },
      },
    }),
    "the folder failing": ({ local }) => ({
      local: {
        ...local,
        write: async () => err(new LocalFolderFailed(taskStorePath, "in use")),
      } satisfies MemoryLocalFolder,
    }),
  };
  test.each(Object.entries(stoppedHalfway))(
    "by %s once it is on the server, loses nothing, whatever changes before the next sync",
    async (_, broken) => {
      const world = await bothChanged();
      const { local, remote, state } = { ...world, ...broken(world) };

      const stopped = await syncMirror({ local, remote, ...state, now: () => new Date() });

      expect(stopped._tag).toBe("Err");
      expect(tasksIn(await tasksThere(world.remote))).toEqual(["訂旅館", "買票", "打包"]);
      expect(tasksIn(await tasksHere(world.local))).toEqual(["訂旅館", "買票"]);
      await editHere(world.local, washing);
      const next = await fullSync(world);
      await expectBoth(world, ["訂旅館", "買票", "打包", "洗衣服"]);
      expect(await syncedAgain(next)).toEqual(NOTHING);
    },
  );

  test("by it being too large for the server once merged keeps both as they are", async () => {
    const world = await bothChanged();
    const mine = world.local.files();
    const theirs = await tasksThere(world.remote);
    const size = Math.max(
      ...[...Object.values(mine), theirs ?? ""].map((t) => encodeUtf8(t).length),
    );
    const limits = { attachment: size, note: size, unhashedUpload: size };

    const next = await fullSync(world, { limits });

    expect(world.local.files()).toEqual(mine);
    expect(await tasksThere(world.remote)).toEqual(theirs);
    expect(next.state.reports.reported).toEqual([{ path: taskStorePath, reason: "TooLarge" }]);
  });
});

describe("the single-file sync (單檔同步)", () => {
  /** The full sync that `rest` asks for. */
  const thenInFull = async (
    world: World,
    { state, rest }: { state: World["state"]; rest: unknown },
    reason: string,
  ) => {
    expect(rest).toMatchObject({ error: { _tag: "NeedsFullSync", reason } });
    return fullSync({ ...world, state });
  };

  test("of the tasks file saved here ends with the same merge", async () => {
    const [world, full] = [await bothChanged(), await bothChanged()];

    const next = await thenInFull(
      world,
      await syncFiles({ ...world, paths: [TASKS], deleted: new Map() }),
      "changedThere",
    );

    await fullSync(full);
    await expectBoth(world, ["訂旅館", "買票", "打包"]);
    expect(world.local.files()).toEqual(full.local.files());
    expect(await syncedAgain(next)).toEqual(NOTHING);
  });

  test("of the tasks file another device changed ends with the same merge", async () => {
    const [world, full] = [await bothChanged(), await bothChanged()];
    const { cursor } = world.state;
    const changes = unwrap(await world.remote.changesSince(cursor ?? panic("not synced")));

    const next = await thenInFull(
      world,
      await receiveChanges({ ...world, known: new Map(world.known), changes }),
      "changedHere",
    );

    await fullSync(full);
    await expectBoth(world, ["訂旅館", "買票", "打包"]);
    expect(world.local.files()).toEqual(full.local.files());
    expect(await syncedAgain(next)).toEqual(NOTHING);
  });
});
