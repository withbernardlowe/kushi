// The tasks file (任務庫) of a vault on a Kushi server, changed on this device
// and another at once: what the pending list (待送清單) sends is merged, and
// nothing anyone changed is lost.
import { describe, expect, test, vi } from "vitest";
import type { TaskEdit } from "@kushi/core/core/tasks/index.ts";
import type { FileVersion } from "@kushi/core/core/vault/index.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { err, ok, panic } from "@kushi/core/lib/result/index.ts";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { createMemoryRecorder } from "@kushi/core/sync/diagnostics/index.ts";
import {
  createMemoryServerVault,
  ServerUnreachable,
  type ServerVault,
  VersionConflict,
} from "@kushi/core/sync/index.ts";
import { edited, readTasks, TASKS, tasksIn } from "@kushi/core/sync/tasks-file-testing.ts";
import { kushiServerAdapter } from "./kushi-server-vault.ts";
import { memoryCache } from "./local-cache.ts";

const COPY = ".kushi/tasks（Kushi 衝突 12-23 09.05）.json";

let made = 0;
/** What an edit of the task `id`, at `at` (UTC), has besides what it sets. */
const editOf = (id: string, at: string) => {
  const [hour = 0, minute = 0] = at.split(":").map(Number);
  made += 1;
  return { task: id, changeId: `c-${made}`, minute: (hour - 9) * 60 + minute };
};

/** `text`, a tasks file's, with a task added, whose ID is its title. */
const adding = (text: string | undefined, title: string, at = "09:00"): string =>
  edited(text, { ...editOf(title, at), set: { title } });
const editing = (text: string, id: string, set: TaskEdit, at: string): string =>
  edited(text, { ...editOf(id, at), set });

const HOTEL = adding(undefined, "訂旅館", "08:00");

/**
 * A device on a server whose tasks file is `text` (none when undefined). It
 * has listed the vault, and read the file unless `unread`.
 */
const openDevice = async (
  text: string | undefined,
  options: { readonly unread?: boolean; readonly retryEvery?: number } = {},
) => {
  const memory = createMemoryServerVault({
    files: text === undefined ? { "a.md": "" } : { "a.md": "", [TASKS]: text },
  });
  const state: {
    reachable: boolean;
    /** Whether the answer to the next write is lost once the server took it. */
    loseNextAnswer: boolean;
    /** Done once, before the server takes the file with what both devices added (打包 and 買票). */
    beforeMerged: (() => Promise<unknown>) | undefined;
    /** Done once, after the server read a file and before this device has it. */
    afterRead: (() => Promise<unknown>) | undefined;
    /** Every write is refused, as if another device were always first. */
    alwaysChanged: boolean;
    writes: number;
    readonly reads: string[];
  } = {
    reachable: true,
    loseNextAnswer: false,
    beforeMerged: undefined,
    afterRead: undefined,
    alwaysChanged: false,
    writes: 0,
    reads: [],
  };
  const refused = () => err(new ServerUnreachable("offline"));
  const guarded =
    <A extends unknown[], T>(call: (...args: A) => Promise<T>) =>
    async (...args: A) =>
      state.reachable ? call(...args) : refused();
  const taking =
    <A extends unknown[], T extends { readonly _tag: string }>(call: (...args: A) => Promise<T>) =>
    async (...args: A) => {
      state.writes += 1;
      const answer = await call(...args);
      if (!state.loseNextAnswer || answer._tag === "Err") return answer;
      Object.assign(state, { reachable: false, loseNextAnswer: false });
      return refused();
    };
  const write = taking(async (...args: Parameters<ServerVault["write"]>) =>
    state.alwaysChanged ? err(new VersionConflict(TASKS, "another")) : memory.write(...args),
  );
  const server: ServerVault = {
    ...memory,
    list: guarded(memory.list),
    changesSince: guarded(memory.changesSince),
    read: guarded(async (path) => {
      state.reads.push(path);
      const answer = await memory.read(path);
      const act = state.afterRead;
      state.afterRead = undefined;
      await act?.();
      return state.reachable ? answer : refused();
    }),
    readMany: guarded(memory.readMany),
    write: guarded(async (...args) => {
      const sent = new TextDecoder().decode(args[1]);
      if (sent.includes("打包") && sent.includes("買票")) {
        const act = state.beforeMerged;
        state.beforeMerged = undefined;
        await act?.();
      }
      return write(...args);
    }),
    create: guarded(taking(memory.create)),
    report: guarded(memory.report),
  };
  const cache = memoryCache();
  const recorder = createMemoryRecorder();
  const load = () => {
    const events = new EventTarget();
    const adapter = kushiServerAdapter("筆記", server, {
      cache,
      events,
      recorder,
      now: () => new Date(2026, 11, 23, 9, 5),
      ...(options.retryEvery === undefined ? {} : { retryEvery: options.retryEvery }),
    });
    const told: string[] = [];
    adapter.capabilities.watch?.((path) => told.push(path));
    return {
      ...adapter,
      told,
      goOffline: () => {
        state.reachable = false;
        events.dispatchEvent(new Event("offline"));
      },
      comeBack: () => {
        state.reachable = true;
        events.dispatchEvent(new Event("online"));
      },
    };
  };
  const device = load();
  const { vault } = device;
  await vault.listTree();
  await vi.waitFor(() => expect(memory.subscribers()).toBe(1));

  /** The tasks file as this device's app gets it. */
  const readHere = async () => {
    const file = await vault.readNote(TASKS);
    return file._tag === "Ok" ? file.value : panic("not readable here", file.error);
  };
  /** Writes the file as the app does: over the version it has, or new when it has none. */
  const writeHere = async (next: string, over: FileVersion | undefined) => {
    const written = await (over === undefined
      ? vault.createNote(TASKS, next)
      : vault.writeNote(TASKS, next, over));
    return written._tag === "Ok" ? written.value : panic("not written", written.error);
  };
  const phone = memory.asDevice("phone");
  const readThere = async () => {
    const file = await phone.read(TASKS);
    return file._tag === "Ok"
      ? { text: new TextDecoder().decode(file.value.content), version: file.value.version }
      : undefined;
  };
  /** Another device writes what `change` makes of the file on the server. */
  const changeThere = async (change: (now: string | undefined) => string) => {
    const now = await readThere();
    const bytes = encodeUtf8(change(now?.text));
    const written = await (now === undefined
      ? phone.create(TASKS, bytes)
      : phone.write(TASKS, bytes, now.version));
    if (written._tag === "Err") panic("the other device did not write", written.error);
  };
  /** The same, and this device's app is told of it, before anything is sent from here. */
  const writeThere = async (change: (now: string | undefined) => string) => {
    await changeThere(change);
    await vi.waitFor(() => expect(device.told).toContain(TASKS));
    device.told.length = 0;
  };
  const textThere = async () => (await readThere())?.text ?? panic("no tasks file on the server");
  const pathsThere = async () => {
    const listing = await phone.list();
    if (listing._tag === "Err") return panic("the server does not list", listing.error);
    return listing.value.entries.flatMap((entry) => (entry.kind === "file" ? [entry.path] : []));
  };
  const allSent = () =>
    vi.waitFor(() => {
      expect(vault.remote.online()).toBe(true);
      expect(vault.remote.pending()).toBe(0);
      expect(vault.remote.syncing()).toBe(false);
    });
  return {
    ...device,
    state,
    cache,
    recorder,
    load,
    memory,
    readHere,
    writeHere,
    changeThere,
    writeThere,
    textThere,
    pathsThere,
    allSent,
  };
};

const titles = (text: string) => tasksIn(text).toSorted();

describe("the tasks file changed here offline and on another device", () => {
  test("has what both added, here too, with no conflict copy", async () => {
    const device = await openDevice(HOTEL);
    const { text, version } = await device.readHere();
    device.goOffline();
    const token = await device.writeHere(adding(text, "買票"), version);
    await device.writeThere((now) => adding(now, "打包"));
    device.comeBack();
    await device.allSent();

    expect(titles(await device.textThere())).toEqual(["打包", "訂旅館", "買票"].toSorted());
    expect(await device.pathsThere()).toEqual(["a.md", TASKS]);
    // The app is told, and what it had is no longer the version there is.
    await vi.waitFor(() => expect(device.told).toContain(TASKS));
    const here = await device.readHere();
    expect(here.text).toBe(await device.textThere());
    expect(here.version).not.toEqual(token);
  });

  test("has both changes of one task, and the later of two to one field", async () => {
    const device = await openDevice(HOTEL);
    const { text, version } = await device.readHere();
    device.goOffline();
    const moved = editing(text, "訂旅館", { day: "2026-12-28" }, "10:00");
    await device.writeHere(editing(moved, "訂旅館", { title: "較早的" }, "11:00"), version);
    await device.writeThere((now) =>
      editing(now ?? "", "訂旅館", { status: "done", title: "較晚的" }, "12:00"),
    );
    device.comeBack();
    await device.allSent();

    const [task] = readTasks(await device.textThere()).tasks;
    expect(task).toMatchObject({ day: "2026-12-28", status: "done", title: "較晚的" });
    expect(task?.changes.map(({ set }) => set.title)).toEqual([
      "訂旅館",
      undefined,
      "較早的",
      "較晚的",
    ]);
    expect(await device.pathsThere()).toEqual(["a.md", TASKS]);
  });

  test("keeps deleted a task deleted on one of them", async () => {
    const device = await openDevice(HOTEL);
    const { text, version } = await device.readHere();
    device.goOffline();
    await device.writeHere(editing(text, "訂旅館", { title: "訂民宿" }, "12:00"), version);
    await device.writeThere((now) => editing(now ?? "", "訂旅館", { deleted: true }, "10:00"));
    device.comeBack();
    await device.allSent();
    expect(readTasks(await device.textThere()).tasks[0]).toMatchObject({
      deleted: true,
      title: "訂民宿",
    });
  });

  test("made on both is made one", async () => {
    const device = await openDevice(undefined);
    device.goOffline();
    await device.writeHere(adding(undefined, "買票"), undefined);
    await device.writeThere((now) => adding(now, "打包"));
    device.comeBack();
    await device.allSent();
    expect(titles(await device.textThere())).toEqual(["打包", "買票"]);
    expect(await device.pathsThere()).toEqual(["a.md", TASKS]);
    await vi.waitFor(() => expect(device.told).toContain(TASKS));
  });

  test("is not written when the server has all of it already", async () => {
    const device = await openDevice(HOTEL);
    const { text, version } = await device.readHere();
    device.goOffline();
    const here = adding(text, "買票");
    await device.writeHere(here, version);
    // Sent by another tab, and added to since.
    await device.writeThere(() => adding(here, "打包"));
    const before = await device.textThere();
    device.comeBack();
    await device.allSent();
    // The one that found it changed; none after it.
    expect(device.state.writes).toBe(1);
    expect(await device.textThere()).toBe(before);
    expect((await device.readHere()).text).toBe(before);
  });
});

describe("the tasks file changed again while it is being merged", () => {
  test("here, by an app that does not know of the merge yet: nothing is lost", async () => {
    const device = await openDevice(HOTEL);
    const { text, version } = await device.readHere();
    device.goOffline();
    const first = adding(text, "買票");
    const token = await device.writeHere(first, version);
    await device.writeThere((now) => adding(now, "打包"));
    // The merge is on its way: the app writes on top of what it wrote before.
    device.state.beforeMerged = async () => {
      await device.writeHere(adding(first, "換錢"), token);
    };
    device.comeBack();
    await device.allSent();
    expect(titles(await device.textThere())).toEqual(["打包", "換錢", "訂旅館", "買票"].toSorted());
    expect((await device.readHere()).text).toBe(await device.textThere());
    expect(await device.pathsThere()).toEqual(["a.md", TASKS]);
  });

  test("here, right after it: the write is refused, as the file is not what the app has", async () => {
    const device = await openDevice(HOTEL);
    const { text, version } = await device.readHere();
    device.goOffline();
    const first = adding(text, "買票");
    const token = await device.writeHere(first, version);
    await device.writeThere((now) => adding(now, "打包"));
    device.comeBack();
    await device.allSent();
    const refused = { _tag: "Err", error: { _tag: "ChangedOutside" } };
    const second = adding(first, "換錢");
    expect(await device.vault.writeNote(TASKS, second, token)).toMatchObject(refused);
    device.goOffline();
    expect(await device.vault.writeNote(TASKS, second, token)).toMatchObject(refused);
    // Offline, what was merged is here to go on from.
    expect((await device.readHere()).text).toBe(await device.textThere());
  });

  test("on the other device: it is merged again", async () => {
    const device = await openDevice(HOTEL);
    const { text, version } = await device.readHere();
    device.goOffline();
    await device.writeHere(adding(text, "買票"), version);
    await device.writeThere((now) => adding(now, "打包"));
    device.state.beforeMerged = () => device.changeThere((now) => adding(now, "換錢"));
    device.comeBack();
    await device.allSent();
    expect(titles(await device.textThere())).toEqual(["打包", "換錢", "訂旅館", "買票"].toSorted());
  });

  test("over and over: it waits, and is tried again later", async () => {
    const device = await openDevice(HOTEL, { retryEvery: 20 });
    const { text, version } = await device.readHere();
    device.goOffline();
    await device.writeHere(adding(text, "買票"), version);
    device.state.alwaysChanged = true;
    device.comeBack();
    await vi.waitFor(() => expect(device.state.writes).toBeGreaterThan(1));
    expect(device.vault.remote.pending()).toBe(1);
    // Not told as the server's failing, which it did not.
    const [stopped] = device.recorder.events.filter(({ _tag }) => _tag === "PendingSent");
    expect(stopped).toMatchObject({ outcome: "stopped", error: "MergeGivenUp", waiting: 1 });
    expect(stopped).not.toHaveProperty("status");
    device.state.alwaysChanged = false;
    await device.allSent();
    expect(titles(await device.textThere())).toEqual(["訂旅館", "買票"].toSorted());
  });
});

describe("the tasks file sent, and the answer lost", () => {
  test("once merged, the next write here does not take back what was merged", async () => {
    const device = await openDevice(HOTEL);
    const { text, version } = await device.readHere();
    device.goOffline();
    const first = adding(text, "買票");
    const token = await device.writeHere(first, version);
    await device.writeThere((now) => adding(now, "打包"));
    // The write of the merged file is taken, its answer lost.
    device.state.beforeMerged = async () => {
      device.state.loseNextAnswer = true;
    };
    device.comeBack();
    await vi.waitFor(async () => expect(titles(await device.textThere())).toHaveLength(3));
    await vi.waitFor(() => expect(device.vault.remote.online()).toBe(false));
    await device.writeHere(adding(first, "換錢"), token);
    device.comeBack();
    await device.allSent();
    expect(titles(await device.textThere())).toEqual(["打包", "換錢", "訂旅館", "買票"].toSorted());
    expect(await device.pathsThere()).toEqual(["a.md", TASKS]);
  });

  test("is not sent again, and the app goes on from what it has", async () => {
    const device = await openDevice(HOTEL);
    const { text, version } = await device.readHere();
    device.state.loseNextAnswer = true;
    const token = await device.writeHere(adding(text, "買票"), version);
    device.comeBack();
    await device.allSent();
    expect((await device.readHere()).version).toEqual(token);
    expect(await device.pathsThere()).toEqual(["a.md", TASKS]);
  });
});

describe("a tasks file that cannot be merged", () => {
  test.each([
    ["one that cannot be read", "壞了"],
    ["one of a newer version", '{"version":2,"tasks":[]}'],
  ])(
    "%s on the server is left alone, and what was changed here is in a conflict copy",
    async (_, there) => {
      const device = await openDevice(HOTEL);
      const { text, version } = await device.readHere();
      device.goOffline();
      const here = adding(text, "買票");
      await device.writeHere(here, version);
      await device.writeThere(() => there);
      device.comeBack();
      await device.allSent();
      expect(await device.textThere()).toBe(there);
      const copy = await device.memory.read(notePath(COPY));
      expect(copy._tag === "Ok" && new TextDecoder().decode(copy.value.content)).toBe(here);
      // The app, which had its own text until now, is told to look.
      await vi.waitFor(() => expect(device.told).toContain(TASKS));
      expect((await device.readHere()).text).toBe(there);
    },
  );
});

describe("the tasks file on this device (本機快取)", () => {
  test("is there offline though it was never opened, and only the notes seen are kept", async () => {
    const device = await openDevice(HOTEL);
    await vi.waitFor(async () => expect(await device.cache.readNote(TASKS)).toBeDefined());
    device.goOffline();
    expect(await device.load().vault.readNote(TASKS)).toMatchObject(ok({ text: HOTEL }));
    expect(await device.cache.readNote(notePath("a.md"))).toBeUndefined();
  });

  test("follows what other devices write, downloaded only when it changed", async () => {
    const device = await openDevice(HOTEL);
    await vi.waitFor(async () => expect(await device.cache.readNote(TASKS)).toBeDefined());
    await device.vault.listTree();
    await device.vault.listTree();
    expect(device.state.reads).toEqual([TASKS]);
    await device.writeThere((now) => adding(now, "打包"));
    await device.vault.listTree();
    const now = await device.textThere();
    await vi.waitFor(async () => expect((await device.cache.readNote(TASKS))?.text).toBe(now));
    expect(device.state.reads).toEqual([TASKS, TASKS]);
  });

  test("downloaded while it was written here does not take the text kept back", async () => {
    const device = await openDevice(HOTEL);
    const { text, version } = await device.readHere();
    await device.writeThere((now) => adding(now, "打包"));
    const next = adding(await device.textThere(), "買票");
    device.state.afterRead = async () => {
      await device.changeThere(() => next);
      await device.vault.listTree();
    };
    await device.vault.listTree();
    await vi.waitFor(async () => expect((await device.cache.readNote(TASKS))?.text).toBe(next));
    expect(text).toBe(HOTEL);
    expect(version).toBeDefined();
  });

  test("older than the file list, as the connection went first, can be changed offline all the same", async () => {
    const device = await openDevice(HOTEL);
    const { text } = await device.readHere();
    await device.writeThere((now) => adding(now, "打包"));
    // The list comes, the text does not.
    device.state.afterRead = async () => {
      device.state.reachable = false;
    };
    await device.vault.listTree();
    await vi.waitFor(() => expect(device.vault.remote.online()).toBe(false));
    const here = await device.readHere();
    expect(here.text).toBe(text);
    await device.writeHere(adding(here.text, "買票"), here.version);
    device.comeBack();
    await device.allSent();
    expect(titles(await device.textThere())).toEqual(["打包", "訂旅館", "買票"].toSorted());
  });
});
