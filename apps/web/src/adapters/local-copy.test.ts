// The Local Copy (本機副本) adapter on its own, over a folder in the origin
// private file system and a memory server: what it keeps in the folder's
// `.kushi/local/` across a reload.
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { err, ok, panic } from "@kushi/core/lib/result/index.ts";
import {
  type Capabilities,
  type Changes,
  CursorExpired,
  createMemoryServerVault,
  createSyncLog,
  LocalFolderFailed,
  ServerFailed,
  ServerUnreachable,
  type ServerVault,
  TooLarge,
  Unauthenticated,
} from "@kushi/core/sync/index.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryRecorder, type DiagnosticEvent } from "@kushi/core/sync/diagnostics/index.ts";
import type { ReportEvent } from "@kushi/core/sync/protocol.ts";
import { decodeUtf8, encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import {
  AlreadyExists,
  moveToTrash,
  type Vault,
  type VaultEntry,
  type VaultFile,
} from "@kushi/core/core/vault/index.ts";
import { taskStorePath } from "@kushi/core/core/tasks/index.ts";
import { edited, tasksIn } from "@kushi/core/sync/tasks-file-testing.ts";
import type { RemoteVault } from "./remote-vault.ts";
import { fileSystemVault } from "./file-system-vault.ts";
import { localCopyAdapter, type LocalCopyOptions } from "./local-copy.ts";
import { readSyncState, removeLocalState } from "./local-copy-folder.ts";
import { type RemoteStatus, StopSyncFailed } from "./remote-vault.ts";

const SCRATCH = "local-copy-adapter-tests";

afterEach(async () => {
  await (
    await navigator.storage.getDirectory()
  )
    .removeEntry(SCRATCH, { recursive: true })
    .catch(() => undefined);
});

const newFolder = async (): Promise<FileSystemDirectoryHandle> => {
  const scratch = await (
    await navigator.storage.getDirectory()
  ).getDirectoryHandle(SCRATCH, { create: true });
  return scratch.getDirectoryHandle(crypto.randomUUID(), { create: true });
};

/**
 * A Local Copy of the vault on `server` in `folder`, as the app opens one. The
 * origin names the Web Lock its syncs take: copies in one folder share it, as
 * tabs do, and each test's folder has its own.
 */
const open = (
  folder: FileSystemDirectoryHandle,
  server: ServerVault,
  options: Partial<LocalCopyOptions> = {},
) =>
  localCopyAdapter({
    name: "日記本",
    vaultId: "vault-1",
    folder,
    server,
    origin: `https://${folder.name}.test`,
    offlineAccess: { read: () => "folder", write: () => undefined },
    syncDelay: 0,
    retryEvery: 60_000,
    lookEvery: 60_000,
    events: new EventTarget(),
    ...options,
  });

const imported: ReportEvent = { type: "imported", imported: 2, notImported: 0, failed: [] };

/** The kinds of entry in `server`'s activity log that are reports. */
const reportsOn = async (server: ServerVault): Promise<string[]> => {
  const read = await server.activity();
  if (read._tag === "Err") return panic("activity failed", read.error);
  return read.value.entries.flatMap(({ event }) => (event.type === "imported" ? [event.type] : []));
};

describe("a Local Copy's reports (回報)", () => {
  test("one made offline is kept in the folder, and sent once the Local Copy opens again online", async () => {
    const server = createMemoryServerVault({ files: { "a.md": "甲" } });
    const offline: ServerVault = {
      ...server,
      report: async () => err(new ServerUnreachable("connection refused")),
    };
    const folder = await newFolder();
    const first = open(folder, offline);

    first.vault.remote.report?.(imported);

    await expect
      .poll(async () => {
        const state = await readSyncState(folder);
        return state._tag === "Ok" ? state.value.reports.unsent.map((each) => each.event) : [];
      })
      .toEqual([imported]);
    expect(await reportsOn(server)).toEqual([]);

    // As after the page loads again, the server in reach.
    open(folder, server);

    await expect.poll(() => reportsOn(server)).toEqual(["imported"]);
  });
});

/** The file at `raw` in `vault`'s list. */
const listedFile = async (vault: Vault, raw: string): Promise<VaultFile | undefined> => {
  const tree = await vault.listTree();
  if (tree._tag === "Err") return panic("the vault cannot be listed", tree.error);
  const filesIn = (entries: readonly VaultEntry[]): VaultFile[] =>
    entries.flatMap((entry) => (entry.kind === "file" ? [entry] : filesIn(entry.children)));
  return filesIn(tree.value).find((entry) => entry.path === raw);
};
const timeOf = async (vault: Vault, raw: string) => (await listedFile(vault, raw))?.modifiedAt;

/**
 * A watched Local Copy in a new folder, synced once, that stops with what
 * `stop` does. It looks at the folder only on `lookNow`, and `hold` keeps
 * whatever takes the lock next waiting there until it is let go.
 */
const openToStop = async (
  stop: (folder: FileSystemDirectoryHandle) => ReturnType<typeof removeLocalState>,
) => {
  const server = createMemoryServerVault({ files: { "a.md": "甲" } });
  const folder = await newFolder();
  const events = new EventTarget();
  let queue: Promise<unknown> = Promise.resolve();
  let held: Promise<void> | undefined;
  const exclusively = <T>(run: () => Promise<T>): Promise<T> => {
    const gate = held;
    held = undefined;
    const ran = queue.then(() => gate).then(run);
    queue = ran.catch(() => undefined);
    return ran;
  };
  const stopSync: NonNullable<RemoteStatus["stopSync"]> = async () => {
    const stopped = await stop(folder);
    return stopped._tag === "Ok" ? ok(copy) : err(new StopSyncFailed(stopped.error));
  };
  const copy = open(folder, server, { events, exclusively, stopSync });
  copy.capabilities.watch?.(() => undefined);
  const { remote } = copy.vault;
  await expect.poll(() => remote.lastSynced() !== undefined && !remote.syncing()).toBe(true);
  return {
    server,
    folder,
    remote,
    stop: async () => (await remote.stopSync?.("opened")) ?? panic("the Local Copy cannot stop"),
    lookNow: () => events.dispatchEvent(new Event("focus")),
    hold: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      held = promise;
      return resolve;
    },
    /** Waits until nothing runs under the lock, nor is about to. */
    idle: async () => {
      let last: Promise<unknown> | undefined;
      while (last !== queue) {
        last = queue;
        await last;
        await nextTask();
      }
    },
  };
};

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** What the folder holds in `.kushi/`, by name. */
const kushiFolderIn = async (folder: FileSystemDirectoryHandle): Promise<string[]> => {
  const names: string[] = [];
  for await (const name of (await folder.getDirectoryHandle(".kushi")).keys()) names.push(name);
  return names;
};

const writeFile = async (folder: FileSystemDirectoryHandle, name: string, text: string) => {
  const writable = await (await folder.getFileHandle(name, { create: true })).createWritable();
  await writable.write(text);
  await writable.close();
};

/** `folder` as another tab has it, which cannot use `.kushi/` while `broken`. */
const breakable = async (folder: FileSystemDirectoryHandle) => {
  const scratch = await (
    await navigator.storage.getDirectory()
  ).getDirectoryHandle(SCRATCH, { create: true });
  const own = await scratch.getDirectoryHandle(folder.name);
  const state = { broken: false, failures: 0 };
  Object.defineProperty(own, "getDirectoryHandle", {
    value: async (name: string, options?: FileSystemGetDirectoryOptions) => {
      if (state.broken && name === ".kushi") {
        state.failures += 1;
        return Promise.reject(new DOMException("in use", "NoModificationAllowedError"));
      }
      return folder.getDirectoryHandle(name, options);
    },
  });
  return { own, state };
};

/**
 * `folder` as a tab has it, where after `slowNextSave` the next write of a.md,
 * once begun (`saving`), ends only on `letSave`.
 */
const savingSlowly = async (folder: FileSystemDirectoryHandle) => {
  const { own } = await breakable(folder);
  const { promise: released, resolve: letSave } = Promise.withResolvers<void>();
  const { promise: saving, resolve: begun } = Promise.withResolvers<void>();
  let slow = false;
  Object.defineProperty(own, "getFileHandle", {
    value: async (name: string, options?: FileSystemGetFileOptions) => {
      const handle = await folder.getFileHandle(name, options);
      if (!slow || name !== "a.md") return handle;
      Object.defineProperty(handle, "createWritable", {
        value: async () => {
          slow = false;
          const writable = await (await folder.getFileHandle(name)).createWritable();
          begun();
          await released;
          return writable;
        },
      });
      return handle;
    },
  });
  const slowNextSave = () => {
    slow = true;
  };
  return { own, slowNextSave, saving, letSave };
};

/** Resolves once `vault` has synced and no sync is running. */
const synced = (vault: RemoteVault) =>
  expect
    .poll(() => vault.remote.lastSynced() !== undefined && !vault.remote.syncing(), {
      timeout: 5000,
    })
    .toBe(true);

/** `memory`, counting the times it is listed: only a full sync lists. */
const countingLists = (memory: ServerVault) => {
  let count = 0;
  const server: ServerVault = {
    ...memory,
    list: async () => {
      count += 1;
      return memory.list();
    },
  };
  return { server, lists: () => count };
};

/** Saves `text` over the note at `raw`, as it is now. */
const save = async (vault: Vault, raw: string, text: string) => {
  const version = await vault.readVersion(notePath(raw));
  if (version._tag === "Err") return panic(`${raw} cannot be read`, version.error);
  const written = await vault.writeNote(notePath(raw), text, version.value);
  return written._tag === "Ok" ? undefined : panic(`${raw} cannot be saved`, written.error);
};

/** The text at `raw` in `folder`, or why there is none. */
const inFolder = async (folder: FileSystemDirectoryHandle, raw: string) => {
  const read = await fileSystemVault(folder).readNote(notePath(raw));
  return read._tag === "Ok" ? read.value.text : read.error._tag;
};

/** The text at `raw` on `server`; undefined when nothing is there. */
const textOn = async (server: ServerVault, raw: string) => {
  const read = await server.read(notePath(raw));
  return read._tag === "Ok" ? new TextDecoder().decode(read.value.content) : undefined;
};

/** The files on `server`, conflict copies too. */
const pathsOn = async (server: ServerVault) => {
  const listed = await server.list();
  if (listed._tag === "Err") return panic("the server cannot be listed", listed.error);
  return listed.value.entries.flatMap(({ kind, path }) => (kind === "file" ? [path] : []));
};

/** Every file on `server`, as text by path. */
const filesOn = async (server: ServerVault) => {
  const paths = await pathsOn(server);
  return Object.fromEntries(
    await Promise.all(paths.map(async (path) => [path, await textOn(server, path)] as const)),
  );
};

/** What `folder` keeps of its last sync but for where the change log was, and the hashes. */
const keptOf = async (folder: FileSystemDirectoryHandle) => {
  const state = await readSyncState(folder);
  const local = await (await folder.getDirectoryHandle(".kushi")).getDirectoryHandle("local");
  const hashes = await (await local.getFileHandle("hashes.json")).getFile();
  return {
    state: state._tag === "Ok" ? { ...state.value, cursor: "" } : state.error,
    hashes: await hashes.text(),
  };
};

describe("the modification times (修改時間) a Local Copy lists", () => {
  /** A server whose clock the test sets, far from this device's, and which can be cut off. */
  const serverAt = (files: Record<string, string>) => {
    const state = { time: 1000, reachable: true };
    const memory = createMemoryServerVault({ files }, { now: () => state.time });
    const cutOff = () => err(new ServerUnreachable("offline"));
    const server: ServerVault = {
      ...memory,
      list: async () => (state.reachable ? memory.list() : cutOff()),
    };
    return { state, memory, server };
  };

  test("are the server's, not those of the files the sync wrote", async () => {
    const { state, memory, server } = serverAt({ "a.md": "甲", "日記/b.md": "乙" });
    const { vault, capabilities } = open(await newFolder(), server);
    const stop = capabilities.watch?.(() => undefined);
    await synced(vault);

    expect(await timeOf(vault, "a.md")).toBe(1000);
    expect(await timeOf(vault, "日記/b.md")).toBe(1000);

    state.time = 2000;
    const read = await memory.read(notePath("a.md"));
    if (read._tag === "Err") return panic("a.md is not on the server");
    await memory.write(notePath("a.md"), encodeUtf8("甲改"), read.value.version);
    await expect.poll(() => timeOf(vault, "a.md")).toBe(2000);
    stop?.();
    return undefined;
  });

  test("are the server's while the first download goes on", async () => {
    const { server } = serverAt({ "a.md": "甲", "b.md": "乙" });
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow: ServerVault = {
      ...server,
      read: async (path) => {
        if (path === "b.md") await held;
        return server.read(path);
      },
    };
    const folder = await newFolder();
    const { vault } = open(folder, slow);
    await expect
      .poll(() =>
        folder.getFileHandle("a.md").then(
          () => true,
          () => false,
        ),
      )
      .toBe(true);

    expect(await timeOf(vault, "a.md")).toBe(1000);
    expect(await timeOf(vault, "b.md")).toBe(1000);
    release();
    await synced(vault);
  });

  test("offline, are the last the server gave, and this device's for a file changed since", async () => {
    const before = Date.now();
    const { state, server } = serverAt({ "a.md": "甲", "b.md": "乙", "c.md": "丙", "d.md": "丁" });
    const folder = await newFolder();
    await synced(open(folder, server).vault);

    // As after the page loads again, the server out of reach.
    state.reachable = false;
    const { vault } = open(folder, server);
    await expect.poll(() => vault.remote.online()).toBe(false);
    const read = await vault.readNote(notePath("b.md"));
    if (read._tag === "Err") return panic("b.md is not in the folder");
    await vault.writeNote(notePath("b.md"), "乙改", read.value.version);
    await writeFile(folder, "c.md", "在 Obsidian 改的");
    const d = await vault.readVersion(notePath("d.md"));
    if (d._tag === "Err") return panic("d.md is not in the folder");
    await vault.moveFile(notePath("d.md"), notePath("新/d.md"), d.value);

    expect(await timeOf(vault, "a.md")).toBe(1000);
    expect(await timeOf(vault, "b.md")).toBeGreaterThanOrEqual(before);
    expect(await timeOf(vault, "c.md")).toBeGreaterThanOrEqual(before);
    expect(await timeOf(vault, "新/d.md")).toBe(1000);
    return undefined;
  });
});

describe("deleting while the first download goes on", () => {
  const trashOn = async (server: ServerVault) => {
    const read = await server.trash();
    return read._tag === "Ok" ? read.value.map((file) => file.path) : panic("no trash", read.error);
  };

  const onServer = async (server: ServerVault) => {
    const read = await server.list();
    return read._tag === "Ok" ? read.value.entries.map((entry) => entry.path) : read.error;
  };

  /** A server whose `held` file does not come down until `release` lets it, or `cut` ends the sync. */
  const holding = (files: Record<string, string>, held: string) => {
    const memory = createMemoryServerVault({ files });
    const { promise, resolve } = Promise.withResolvers<"go" | "cut">();
    const state = { reachable: true };
    const guarded =
      <A extends unknown[], T>(call: (...args: A) => Promise<T>) =>
      async (...args: A) =>
        state.reachable ? call(...args) : err(new ServerUnreachable("offline"));
    let first = true;
    const server: ServerVault = {
      ...memory,
      list: guarded(memory.list),
      changesSince: guarded(memory.changesSince),
      deleteFile: guarded(memory.deleteFile),
      deleteFolder: guarded(memory.deleteFolder),
      read: guarded(async (path) => {
        if (path === held && first) {
          first = false;
          if ((await promise) === "cut") return err(new ServerUnreachable("cut off"));
        }
        return memory.read(path);
      }),
    };
    return { memory, server, state, release: () => resolve("go"), cut: () => resolve("cut") };
  };

  test("a file not down yet goes into both trashes, and does not come down", async () => {
    const { memory, server, release } = holding({ "a.md": "甲", "工作/b.md": "乙" }, "a.md");
    const folder = await newFolder();
    const { vault } = open(folder, server);
    await expect.poll(() => vault.remote.download?.()).toBeDefined();

    expect((await moveToTrash(vault, notePath("工作/b.md")))._tag).toBe("Ok");
    expect((await vault.removeEmptyFolder(notePath("工作")))._tag).toBe("Ok");

    expect(await inFolder(folder, ".trash/工作/b.md")).toBe("乙");
    expect(await trashOn(memory)).toEqual(["工作/b.md"]);
    release();
    await synced(vault);
    expect(await inFolder(folder, "a.md")).toBe("甲");
    expect(await inFolder(folder, "工作/b.md")).toBe("FileNotFound");
    expect(await onServer(memory)).not.toContain("工作");
  });

  test("a file down already, the download then cut short, does not come back either", async () => {
    const { memory, server, cut } = holding({ "a.md": "甲", "b.md": "乙" }, "b.md");
    const folder = await newFolder();
    const { vault } = open(folder, server);
    await expect.poll(() => inFolder(folder, "a.md")).toBe("甲");
    cut();
    await expect.poll(() => vault.remote.syncing()).toBe(false);

    expect((await moveToTrash(vault, notePath("a.md")))._tag).toBe("Ok");

    await synced(vault);
    expect(await inFolder(folder, "a.md")).toBe("FileNotFound");
    expect(await inFolder(folder, ".trash/a.md")).toBe("甲");
    expect(await trashOn(memory)).toEqual(["a.md"]);
  });

  test("with the server out of reach, neither is deleted, and it says so", async () => {
    const { memory, server, state, cut } = holding({ "a.md": "甲", "b.md": "乙" }, "b.md");
    const folder = await newFolder();
    const { vault } = open(folder, server);
    await expect.poll(() => inFolder(folder, "a.md")).toBe("甲");
    state.reachable = false;
    cut();
    await expect.poll(() => vault.remote.syncing()).toBe(false);

    for (const raw of ["a.md", "b.md"]) {
      expect(await moveToTrash(vault, notePath(raw))).toMatchObject({
        error: { _tag: "VaultAccessFailed" },
      });
    }

    expect(await inFolder(folder, "a.md")).toBe("甲");
    expect(await inFolder(folder, ".trash/a.md")).toBe("FileNotFound");
    expect(await onServer(memory)).toEqual(["a.md", "b.md"]);
  });

  test("a folder another device put a file in meanwhile is not said to be deleted", async () => {
    const { memory, server, release } = holding({ "a.md": "甲", "工作/b.md": "乙" }, "a.md");
    const { vault } = open(await newFolder(), server);
    await expect.poll(() => vault.remote.download?.()).toBeDefined();
    await moveToTrash(vault, notePath("工作/b.md"));
    await memory.create(notePath("工作/c.md"), encodeUtf8("丙"));

    expect(await vault.removeEmptyFolder(notePath("工作"))).toMatchObject({
      error: { _tag: "FolderNotEmpty" },
    });
    release();
    await synced(vault);
  });
});

describe("stopping a Local Copy's sync (停止同步)", () => {
  test("a look at the folder going on meanwhile does not bring .kushi/local/ back", async () => {
    let letLook: () => void = () => undefined;
    let stopping = false;
    const copy = await openToStop(async (folder) => {
      stopping = true;
      const removed = await removeLocalState(folder);
      letLook();
      return removed;
    });
    // Changed outside Kushi, so the look has a hash to save.
    await writeFile(copy.folder, "b.md", "乙");
    letLook = copy.hold();
    copy.lookNow();

    const stopped = copy.stop();
    await nextTask();
    // A stop that does not wait for the look deletes the state first; one that does needs it over.
    if (!stopping) letLook();

    expect((await stopped)._tag).toBe("Ok");
    await copy.idle();
    expect(await kushiFolderIn(copy.folder)).toEqual([]);
  });

  test("a look started once stopping has begun does not bring .kushi/local/ back", async () => {
    let lookNow: () => void = () => undefined;
    const copy = await openToStop(async (folder) => {
      const removed = await removeLocalState(folder);
      lookNow();
      return removed;
    });
    lookNow = copy.lookNow;

    expect((await copy.stop())._tag).toBe("Ok");

    await copy.idle();
    expect(await kushiFolderIn(copy.folder)).toEqual([]);
  });

  test("a report made once .kushi/local/ is deleted is sent without bringing it back", async () => {
    let report: () => void = () => undefined;
    const copy = await openToStop(async (folder) => {
      const removed = await removeLocalState(folder);
      report();
      return removed;
    });
    report = () => copy.remote.report?.(imported);

    expect((await copy.stop())._tag).toBe("Ok");

    await expect.poll(() => reportsOn(copy.server)).toEqual(["imported"]);
    await copy.idle();
    expect(await kushiFolderIn(copy.folder)).toEqual([]);
  });

  test("a stop that fails keeps syncing, looking at the folder, and the reports made meanwhile", async () => {
    let report: () => void = () => undefined;
    const copy = await openToStop(async () => {
      report();
      return err(new LocalFolderFailed(".kushi/local", "in use"));
    });
    report = () => copy.remote.report?.(imported);

    expect((await copy.stop())._tag).toBe("Err");

    await expect.poll(() => reportsOn(copy.server)).toEqual(["imported"]);
    // Synced again after the failure, so what comes next is found by looking.
    await copy.idle();
    await writeFile(copy.folder, "b.md", "乙");
    copy.lookNow();
    await expect
      .poll(async () => (await copy.server.read(notePath("b.md")))._tag, { timeout: 5000 })
      .toBe("Ok");
  });
});

describe("looking at the folder for changes made outside Kushi", () => {
  const EVERY = 10_000;

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Only the timers and the clock a look goes by stand still; the folder and the locks are real. */
  const stopTheClock = () =>
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });

  /**
   * A tab with the Local Copy in `folder` open, watched and synced once, with
   * its own handle on the folder, whose listings it counts. `onLook` runs as
   * each begins.
   */
  const openTab = async (
    folder: FileSystemDirectoryHandle,
    server: ServerVault,
    options: Partial<LocalCopyOptions> = {},
  ) => {
    const scratch = await (
      await navigator.storage.getDirectory()
    ).getDirectoryHandle(SCRATCH, { create: true });
    const own = await scratch.getDirectoryHandle(folder.name);
    const seen = { lists: 0, onLook: () => {} };
    Object.defineProperty(own, "values", {
      value: () => {
        seen.lists += 1;
        seen.onLook();
        return folder.values();
      },
    });
    const events = new EventTarget();
    const { vault, capabilities } = open(own, server, { lookEvery: EVERY, events, ...options });
    const close = capabilities.watch?.(() => undefined) ?? panic("the Local Copy is not watched");
    await synced(vault);
    await locksSettled(folder);
    seen.lists = 0;
    return {
      vault,
      capabilities,
      seen,
      close,
      comeBack: () => events.dispatchEvent(new Event("focus")),
    };
  };

  /** Resolves once no tab syncs or looks at `folder`, or is about to. */
  const locksSettled = async (folder: FileSystemDirectoryHandle) => {
    const { setTimeout: later } = realTimers;
    let quiet = 0;
    while (quiet < 3) {
      await new Promise<void>((resolve) => void later(resolve, 5));
      const { held = [], pending = [] } = await navigator.locks.query();
      const busy = [...held, ...pending].some(
        ({ name }) => name === `kushi-local-copy https://${folder.name}.test vault-1`,
      );
      quiet = busy ? 0 : quiet + 1;
    }
  };
  const realTimers = { setTimeout: globalThis.setTimeout.bind(globalThis) };

  /** Lets `ms` pass, and what that sets going finish. */
  const pass = async (folder: FileSystemDirectoryHandle, ms: number) => {
    vi.advanceTimersByTime(ms);
    await locksSettled(folder);
  };

  test("the next look waits 10 s from the end of the last, or 10 times what that took when longer", async () => {
    stopTheClock();
    const folder = await newFolder();
    const tab = await openTab(folder, createMemoryServerVault({ files: { "a.md": "甲" } }));

    // A look now, from whose end the next is counted: polling moved the clock.
    tab.comeBack();
    await locksSettled(folder);
    tab.seen.lists = 0;

    tab.seen.onLook = () => void vi.advanceTimersByTime(2000);
    await pass(folder, EVERY - 1);
    expect(tab.seen.lists).toBe(0);
    await pass(folder, 1);
    expect(tab.seen.lists).toBe(1);

    tab.seen.onLook = () => {};
    await pass(folder, 19_999);
    expect(tab.seen.lists).toBe(1);
    await pass(folder, 1);
    expect(tab.seen.lists).toBe(2);

    await pass(folder, EVERY - 1);
    expect(tab.seen.lists).toBe(2);
    await pass(folder, 1);
    expect(tab.seen.lists).toBe(3);
    tab.close();
  });

  test("a change syncs once two looks in a row see it the same", async () => {
    stopTheClock();
    const folder = await newFolder();
    const server = createMemoryServerVault({ files: { "a.md": "甲" } });
    const tab = await openTab(folder, server);

    await writeFile(folder, "b.md", "乙");
    await pass(folder, EVERY);
    await writeFile(folder, "b.md", "乙改");
    await pass(folder, EVERY);
    expect(await textOn(server, "b.md")).toBeUndefined();

    await pass(folder, EVERY);
    expect(await textOn(server, "b.md")).toBe("乙改");
    tab.close();
  });

  // More than a look reads at once, so one given up leaves some unread.
  const MANY = Object.fromEntries(
    Array.from({ length: 80 }, (_, index) => [`${String(index).padStart(2, "0")}.md`, "字"]),
  );

  /** Holds the notes' reading once any begins, counting them, until it is let go. */
  const holdReading = () => {
    const begun = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const reading = { count: 0, begun: begun.promise, letGo: () => gate.resolve() };
    // oxlint-disable-next-line typescript/unbound-method -- called with the handle as `this` below
    const { getFile } = FileSystemFileHandle.prototype;
    vi.spyOn(FileSystemFileHandle.prototype, "getFile").mockImplementation(async function (
      this: FileSystemFileHandle,
    ) {
      if (/^\d\d\.md$/.test(this.name)) {
        reading.count += 1;
        begun.resolve();
        await gate.promise;
      }
      return getFile.call(this);
    });
    return reading;
  };

  type Tab = Awaited<ReturnType<typeof openTab>>;
  const acts: readonly (readonly [
    string,
    (tab: Tab, other: Tab) => Promise<unknown>,
    Record<string, string>,
  ])[] = [
    ["a save", ({ vault }) => save(vault, "note.md", "新"), { "note.md": "新" }],
    ["a save in another tab", (_, { vault }) => save(vault, "note.md", "新"), { "note.md": "新" }],
    [
      "a rename",
      ({ capabilities }) =>
        capabilities.renameWithLinks?.(notePath("note.md"), notePath("renamed.md")) ??
        panic("the Local Copy cannot rename"),
      { "renamed.md": "舊" },
    ],
    [
      "stopping the sync",
      ({ vault }) => vault.remote.stopSync?.("opened") ?? panic("the Local Copy cannot stop"),
      { "note.md": "舊" },
    ],
  ];

  test.each(acts)(
    "%s has the look going on given up, and does not wait for the rest of it",
    async (name, act, left) => {
      const folder = await newFolder();
      const server = createMemoryServerVault({ files: { ...MANY, "note.md": "舊" } });
      const elsewhere = open(folder, server);
      const tab = await openTab(folder, server, { stopSync: async () => ok(elsewhere) });
      const other = await openTab(folder, server);
      const reading = holdReading();
      let readByLook: number | undefined;
      const lookOver = () => {
        readByLook ??= reading.count;
      };

      tab.comeBack();
      await reading.begun;
      // The next listing, by either tab, comes once the look is over.
      tab.seen.onLook = lookOver;
      other.seen.onLook = lookOver;
      const acted = act(tab, other).then(() => {
        // Nothing lists the folder after stopping.
        if (name === "stopping the sync") lookOver();
      });
      // Long enough for the change to ask for its sync, and the other tab to hear of it.
      await new Promise((resolve) => setTimeout(resolve, 50));
      reading.letGo();
      await acted;

      await expect.poll(() => readByLook, { timeout: 5000 }).toBeDefined();
      expect(readByLook).toBeLessThan(80);
      await locksSettled(folder);
      // Given up, it is not a folder with files missing.
      expect(await filesOn(server)).toEqual({ ...MANY, ...left });
      tab.close();
      other.close();
    },
  );

  test("coming back during a sync looks at the folder once it is over", async () => {
    const folder = await newFolder();
    let onSynced = () => {};
    const tab = await openTab(folder, createMemoryServerVault({ files: { "a.md": "甲" } }), {
      synced: () => onSynced(),
    });
    tab.vault.remote.retryNow?.();
    await locksSettled(folder);
    const bySync = tab.seen.lists;
    expect(bySync).toBeGreaterThan(0);

    // As the sync ends, past its own listings.
    onSynced = () => tab.comeBack();
    tab.seen.lists = 0;
    tab.vault.remote.retryNow?.();
    await locksSettled(folder);

    expect(tab.seen.lists).toBe(bySync + 1);
    tab.close();
  });

  test("coming back while a look goes on looks again from the start, and syncs at once", async () => {
    stopTheClock();
    const folder = await newFolder();
    const server = createMemoryServerVault({ files: { "00.md": "甲" } });
    const tab = await openTab(folder, server);
    const reading = holdReading();
    vi.advanceTimersByTime(EVERY);
    await reading.begun;
    await writeFile(folder, "b.md", "乙");

    tab.comeBack();
    reading.letGo();

    await expect.poll(() => textOn(server, "b.md"), { timeout: 5000 }).toBe("乙");
    tab.close();
  });

  test("of two tabs one looks now and then, each on coming back; the one closed, the other takes over", async () => {
    stopTheClock();
    const folder = await newFolder();
    const server = createMemoryServerVault({ files: { "a.md": "甲" } });
    const first = await openTab(folder, server);
    const second = await openTab(folder, server);
    first.seen.lists = 0;

    await pass(folder, EVERY);
    await pass(folder, EVERY);
    expect([first.seen.lists, second.seen.lists]).toEqual([2, 0]);

    second.comeBack();
    await locksSettled(folder);
    expect([first.seen.lists, second.seen.lists]).toEqual([2, 1]);

    first.close();
    await writeFile(folder, "b.md", "乙");
    await locksSettled(folder);
    await pass(folder, EVERY);
    await pass(folder, EVERY);
    expect(await textOn(server, "b.md")).toBe("乙");
    expect(first.seen.lists).toBe(2);
    second.close();
  });

  test("a note saved is not taken for a change made outside by the looks after it", async () => {
    stopTheClock();
    const folder = await newFolder();
    const memory = createMemoryServerVault({ files: { "a.md": "甲", "b.md": "乙" } });
    const { server, lists } = countingLists(memory);
    const tab = await openTab(folder, server);
    const before = lists();

    await save(tab.vault, "a.md", "甲改");
    await pass(folder, 0);
    expect(await textOn(server, "a.md")).toBe("甲改");
    // Neither the save nor its push coming back walks the folder.
    expect(tab.seen.lists).toBe(0);

    for (let looks = 1; looks <= 3; looks += 1) {
      await pass(folder, EVERY);
      expect(tab.seen.lists).toBe(looks);
    }
    expect(lists()).toBe(before);
    tab.close();
  });

  test("files made and deleted are not taken for changes made outside by the looks after, in any tab", async () => {
    stopTheClock();
    const folder = await newFolder();
    const memory = createMemoryServerVault({ files: { "a.md": "甲", "工作/b.md": "乙" } });
    const { server, lists } = countingLists(memory);
    const tab = await openTab(folder, server);
    const other = await openTab(folder, server);
    tab.seen.lists = 0;
    const before = lists();

    await tab.vault.createNote(notePath("c.md"), "丙");
    await tab.vault.createFile(notePath("工作/圖.png"), encodeUtf8("圖"));
    await pass(folder, 0);
    await moveToTrash(tab.vault, notePath("工作/b.md"));
    await pass(folder, 0);
    expect(await filesOn(memory)).toEqual({ "a.md": "甲", "c.md": "丙", "工作/圖.png": "圖" });
    // Neither the changes nor their pushes coming back walk the folder, in either tab.
    expect([tab.seen.lists, other.seen.lists]).toEqual([0, 0]);

    for (let looks = 1; looks <= 3; looks += 1) {
      await pass(folder, EVERY);
      expect(tab.seen.lists).toBe(looks);
    }
    other.comeBack();
    await locksSettled(folder);
    expect(other.seen.lists).toBe(1);
    // `filesOn` asks the memory server itself: no sync listed it.
    expect(lists()).toBe(before);
    tab.close();
    other.close();
  });

  test("coming back with a save about to be sent does not sync in full for it, yet finds an outside change", async () => {
    stopTheClock();
    const folder = await newFolder();
    const memory = createMemoryServerVault({ files: { "a.md": "甲", "b.md": "乙" } });
    const { server, lists } = countingLists(memory);
    const tab = await openTab(folder, server, { syncDelay: 500 });
    const before = lists();

    await save(tab.vault, "a.md", "甲改");
    tab.comeBack();
    await locksSettled(folder);
    expect(tab.seen.lists).toBe(1);
    expect(lists()).toBe(before);
    await pass(folder, 500);
    expect(await filesOn(memory)).toEqual({ "a.md": "甲改", "b.md": "乙" });
    expect(lists()).toBe(before);

    await save(tab.vault, "a.md", "又改");
    await writeFile(folder, "b.md", "在 Obsidian 改的");
    tab.comeBack();
    await locksSettled(folder);
    expect(await filesOn(memory)).toEqual({ "a.md": "又改", "b.md": "在 Obsidian 改的" });
    tab.close();
  });

  test("a file the server failed on is still tried again when a sync before that fails otherwise", async () => {
    stopTheClock();
    const folder = await newFolder();
    const memory = createMemoryServerVault({ files: { "a.md": "甲" } });
    const failing = { create: true, list: false };
    const tab = await openTab(
      folder,
      {
        ...memory,
        create: async (...args) =>
          failing.create ? err(new ServerFailed(503)) : memory.create(...args),
        list: async () => (failing.list ? err(new Unauthenticated()) : memory.list()),
      },
      { lookEvery: 3_600_000 },
    );
    await writeFile(folder, "b.md", "乙");
    tab.vault.remote.retryNow?.();
    await locksSettled(folder);
    const retryAt = tab.vault.remote.retryAt?.() ?? panic("nothing is to be tried again");

    failing.list = true;
    tab.vault.remote.retryNow?.();
    await locksSettled(folder);
    expect(tab.vault.remote.retryAt?.()).toEqual(retryAt);
    failing.list = false;
    failing.create = false;
    await pass(folder, 15_000);

    expect(await textOn(memory, "b.md")).toBe("乙");
    tab.close();
  });

  test("where the rules have .trash/ synced, what another program changes in it is still found", async () => {
    const folder = await newFolder();
    const server = createMemoryServerVault({
      files: { "a.md": "甲", ".trash/b.md": "乙", ".kushi/ignore": ".obsidian/\n" },
    });
    const tab = await openTab(folder, server);
    await writeFile(await folder.getDirectoryHandle(".trash"), "b.md", "在 Obsidian 改的");

    tab.comeBack();

    await expect.poll(() => textOn(server, ".trash/b.md")).toBe("在 Obsidian 改的");
    tab.close();
  });

  test("saves that keep having the looks given up do not keep an outside change from being found after", async () => {
    stopTheClock();
    const folder = await newFolder();
    const server = createMemoryServerVault({ files: { "00.md": "甲", "note.md": "舊" } });
    const tab = await openTab(folder, server);
    await writeFile(folder, "00.md", "在 Obsidian 改的");
    for (const text of ["一", "二", "三"]) {
      const reading = holdReading();
      vi.advanceTimersByTime(EVERY);
      await reading.begun;
      await save(tab.vault, "note.md", text);
      vi.advanceTimersByTime(0);
      reading.letGo();
      await locksSettled(folder);
      vi.restoreAllMocks();
      expect(await filesOn(server)).toEqual({ "00.md": "甲", "note.md": text });
    }

    await pass(folder, EVERY);
    await pass(folder, EVERY);
    await pass(folder, 0);

    expect(await filesOn(server)).toEqual({ "00.md": "在 Obsidian 改的", "note.md": "三" });
    tab.close();
  });

  test("a save between two looks does not make an outside change wait for more of them", async () => {
    stopTheClock();
    const folder = await newFolder();
    const server = createMemoryServerVault({ files: { "a.md": "甲", "b.md": "乙" } });
    const tab = await openTab(folder, server);
    await writeFile(folder, "b.md", "在 Obsidian 改的");
    await pass(folder, EVERY);
    await save(tab.vault, "a.md", "甲改");
    await pass(folder, 0);
    expect(await textOn(server, "b.md")).toBe("乙");

    await pass(folder, EVERY);

    expect(await filesOn(server)).toEqual({ "a.md": "甲改", "b.md": "在 Obsidian 改的" });
    tab.close();
  });

  test("a tab whose first sync failed on the folder leaves the looking to another", async () => {
    stopTheClock();
    const folder = await newFolder();
    const server = createMemoryServerVault({ files: { "a.md": "甲" } });
    const { own, state } = await breakable(folder);
    state.broken = true;
    const failed = open(own, server, { lookEvery: EVERY });
    const close = failed.capabilities.watch?.(() => undefined);
    await expect.poll(() => failed.vault.remote.syncing()).toBe(false);
    expect(failed.vault.remote.lastSynced()).toBeUndefined();
    const tab = await openTab(folder, server);

    await writeFile(folder, "b.md", "乙");
    await pass(folder, EVERY);
    await pass(folder, EVERY);

    expect(await textOn(server, "b.md")).toBe("乙");
    tab.close();
    close?.();
  });

  test("the tab that looks stopping its sync, the other takes over", async () => {
    stopTheClock();
    const folder = await newFolder();
    const server = createMemoryServerVault({ files: { "a.md": "甲" } });
    const elsewhere = open(folder, server);
    const first = await openTab(folder, server, { stopSync: async () => ok(elsewhere) });
    const second = await openTab(folder, server);

    expect((await first.vault.remote.stopSync?.("opened"))?._tag).toBe("Ok");
    await locksSettled(folder);
    await writeFile(folder, "b.md", "乙");
    await pass(folder, EVERY);
    await pass(folder, EVERY);

    expect(await textOn(server, "b.md")).toBe("乙");
    second.close();
  });
});

describe("changes the folder has already (認出已經同步過的變更)", () => {
  /**
   * A server that counts the times it is listed, twice in a full sync, and
   * whose pushes wait from `hold` on until `release` gives them all as one
   * batch or `releaseEach` one by one. From `goSilent` on, the subscriptions
   * made until then tell nothing more, as over a half-open connection.
   */
  const pushingServer = (files: Record<string, string>) => {
    const memory = createMemoryServerVault({ files });
    let lists = 0;
    let pushed = 0;
    let subscriptions = 0;
    /** The subscriptions up to this one are silent. */
    let silentTo = 0;
    /** How many files `changes` are about: the first sync makes the folder `.kushi`, told of too. */
    const filesIn = ({ changes }: Changes) =>
      changes.filter((change) => change.type !== "create" || change.entry.kind === "file").length;
    let holding = false;
    let held: { readonly give: (changes: Changes) => void; readonly changes: Changes }[] = [];
    const server: ServerVault = {
      ...memory,
      list: async () => {
        lists += 1;
        return memory.list();
      },
      subscribe: (cursor, listener) => {
        subscriptions += 1;
        const nth = subscriptions;
        const give = (changes: Changes) => {
          if (nth <= silentTo) return;
          pushed += filesIn(changes);
          listener.changes(changes);
        };
        return memory.subscribe(cursor, {
          ...listener,
          changes: (changes) => {
            if (holding) held.push({ give, changes });
            else give(changes);
          },
        });
      },
    };
    const letGo = () => {
      const all = held;
      held = [];
      holding = false;
      return all;
    };
    return {
      memory,
      server,
      fullSyncs: () => lists / 2,
      /** How many changes to files the copies were told of. */
      pushed: () => pushed,
      /** How many times it was subscribed to. */
      subscriptions: () => subscriptions,
      goSilent: () => {
        silentTo = subscriptions;
      },
      heldBack: () => held.reduce((count, { changes }) => count + filesIn(changes), 0),
      hold: () => {
        holding = true;
      },
      release: () => {
        const all = letGo();
        const last = all.at(-1) ?? panic("nothing was held back");
        last.give({
          changes: all.flatMap(({ changes }) => changes.changes),
          cursor: last.changes.cursor,
        });
      },
      releaseEach: () => {
        for (const { give, changes } of letGo()) give(changes);
      },
    };
  };

  type Tab = {
    readonly vault: RemoteVault;
    readonly told: string[];
    readonly look: () => void;
    readonly rename: (
      from: string,
      to: string,
    ) => ReturnType<NonNullable<Capabilities["renameWithLinks"]>> | undefined;
  };

  /** A watched Local Copy in `folder`, synced, with the paths its screen is told of. */
  const openTab = async (
    folder: FileSystemDirectoryHandle,
    server: ServerVault,
    options: Partial<LocalCopyOptions> = {},
  ): Promise<Tab> => {
    const events = new EventTarget();
    const copy = open(folder, server, { events, ...options });
    const told: string[] = [];
    copy.capabilities.watch?.((path) => told.push(path));
    await synced(copy.vault);
    const tab = {
      vault: copy.vault,
      told,
      /** Looks at the folder, as on coming back to Kushi. */
      look: () => events.dispatchEvent(new Event("focus")),
      rename: (from: string, to: string) =>
        copy.capabilities.renameWithLinks?.(notePath(from), notePath(to)),
    };
    await idle(folder, tab);
    // What the first sync brought down.
    told.length = 0;
    return tab;
  };

  /** Waits until none of `tabs` syncs, nor does anything under their lock, nor is about to. */
  const idle = async (folder: FileSystemDirectoryHandle, ...tabs: readonly Tab[]) => {
    for (let quiet = 0; quiet < 5; quiet += 1) {
      await navigator.locks.request(
        `kushi-local-copy https://${folder.name}.test vault-1`,
        () => undefined,
      );
      await nextTask();
      if (tabs.some(({ vault }) => vault.remote.syncing() || vault.remote.pending() > 0)) quiet = 0;
    }
  };

  /** Writes `raw` on the server as another device. */
  const writeElsewhere = async (server: ServerVault, raw: string, text: string) => {
    const read = await server.read(notePath(raw));
    if (read._tag === "Err") return panic(`${raw} is not on the server`, read.error);
    return server.write(notePath(raw), encodeUtf8(text), read.value.version);
  };

  test("a note saved is synced alone, its push coming back included", async () => {
    const { memory, server, fullSyncs, pushed } = pushingServer({ "a.md": "甲" });
    const folder = await newFolder();
    const tab = await openTab(folder, server);
    const before = fullSyncs();

    await save(tab.vault, "a.md", "甲改");
    await expect.poll(pushed).toBe(1);
    await idle(folder, tab);

    expect(fullSyncs() - before).toBe(0);
    expect(await textOn(memory, "a.md")).toBe("甲改");
    // Its own change is no news to the screen.
    expect(tab.told).toEqual([]);
  });

  test("a note made in a new folder is synced in full, then deleted, alone", async () => {
    const { memory, server, fullSyncs, pushed } = pushingServer({ "a.md": "甲" });
    const folder = await newFolder();
    const tab = await openTab(folder, server);
    const before = fullSyncs();

    await tab.vault.createNote(notePath("工作/b.md"), "乙");
    await expect.poll(pushed).toBe(1);
    await idle(folder, tab);
    expect(fullSyncs() - before).toBe(1);

    await moveToTrash(tab.vault, notePath("工作/b.md"));
    await expect.poll(pushed).toBe(2);
    await idle(folder, tab);
    expect(fullSyncs() - before).toBe(1);
    expect(await textOn(memory, "工作/b.md")).toBeUndefined();
  });

  test("saved twice, the first version's push coming late neither syncs nor brings it back", async () => {
    const { memory, server, fullSyncs, hold, heldBack, releaseEach } = pushingServer({
      "a.md": "甲",
    });
    const folder = await newFolder();
    const tab = await openTab(folder, server);
    hold();
    await save(tab.vault, "a.md", "第一版");
    await expect.poll(heldBack).toBe(1);
    await idle(folder, tab);
    await save(tab.vault, "a.md", "第二版");
    await expect.poll(heldBack).toBe(2);
    await idle(folder, tab);
    const before = fullSyncs();

    releaseEach();
    await idle(folder, tab);

    expect(fullSyncs() - before).toBe(0);
    expect(await inFolder(folder, "a.md")).toBe("第二版");
    expect(await textOn(memory, "a.md")).toBe("第二版");
  });

  test("another device's change pushed in one batch with this one's comes into the folder", async () => {
    const { memory, server, hold, heldBack, release } = pushingServer({
      "a.md": "甲",
      "b.md": "乙",
    });
    const folder = await newFolder();
    const tab = await openTab(folder, server);
    hold();
    await save(tab.vault, "a.md", "甲改");
    await expect.poll(heldBack).toBe(1);
    await idle(folder, tab);
    await writeElsewhere(memory.asDevice("手機"), "b.md", "手機改的");
    await expect.poll(heldBack).toBe(2);
    expect(await inFolder(folder, "b.md")).toBe("乙");

    release();

    await expect.poll(() => inFolder(folder, "b.md")).toBe("手機改的");
    expect(await inFolder(folder, "a.md")).toBe("甲改");
    // Told once the sync that brought it down is over.
    await expect.poll(() => tab.told).toContain("b.md");
  });

  test("saved in one tab, neither syncs in full, but the other shows it", async () => {
    const { server, fullSyncs, pushed } = pushingServer({ "a.md": "甲" });
    const folder = await newFolder();
    const tab = await openTab(folder, server);
    const other = await openTab(folder, server);
    await idle(folder, tab, other);
    const before = fullSyncs();

    await save(tab.vault, "a.md", "甲改");
    // Told to both tabs.
    await expect.poll(pushed).toBe(2);
    await idle(folder, tab, other);

    expect(fullSyncs() - before).toBe(0);
    expect(other.told).toEqual(["a.md"]);
    expect(tab.told).toEqual([]);
  });

  test("a save another tab sent counts as synced here too (上次同步)", async () => {
    const { server } = pushingServer({ "a.md": "甲" });
    const folder = await newFolder();
    const tab = await openTab(folder, server);
    let time = new Date(2026, 11, 10, 9, 0);
    const told: Date[] = [];
    const other = await openTab(folder, server, {
      now: () => time,
      synced: (at) => told.push(at),
    });
    time = new Date(2026, 11, 10, 9, 30);

    await save(tab.vault, "a.md", "甲改");

    await expect.poll(() => other.vault.remote.lastSynced()).toEqual(time);
    expect(told.at(-1)).toEqual(time);
  });

  test("a save in another tab that this one's own sync comes upon first is shown all the same", async () => {
    const { server, hold, heldBack } = pushingServer({ "a.md": "甲", "b.md": "乙" });
    const folder = await newFolder();
    const tab = await openTab(folder, server);
    const other = await openTab(folder, server);
    await idle(folder, tab, other);
    hold();
    await save(tab.vault, "a.md", "甲改");
    await expect.poll(heldBack).toBe(2);
    await idle(folder, tab, other);

    await save(other.vault, "b.md", "乙改");
    await idle(folder, tab, other);

    expect(other.told).toEqual(["a.md"]);
  });

  test("another tab then looking at the folder takes the save for no change made outside, yet finds one", async () => {
    const { memory, server, fullSyncs, pushed } = pushingServer({ "a.md": "甲", "b.md": "乙" });
    const folder = await newFolder();
    const tab = await openTab(folder, server);
    const other = await openTab(folder, server);
    await idle(folder, tab, other);
    const before = fullSyncs();
    await save(tab.vault, "a.md", "甲改");
    await expect.poll(pushed).toBe(2);
    await idle(folder, tab, other);

    other.look();
    await idle(folder, tab, other);
    expect(fullSyncs() - before).toBe(0);

    await writeFile(folder, "b.md", "在 Obsidian 改的");
    other.look();
    await expect.poll(() => textOn(memory, "b.md")).toBe("在 Obsidian 改的");
  });

  test("a file another program changes before this tab hears of a save elsewhere is still found", async () => {
    const { memory, server, hold, heldBack, releaseEach } = pushingServer({
      "a.md": "甲",
      "b.md": "乙",
    });
    const folder = await newFolder();
    const tab = await openTab(folder, server);
    const other = await openTab(folder, server);
    await idle(folder, tab, other);
    hold();
    await save(tab.vault, "a.md", "甲改");
    await expect.poll(heldBack).toBe(2);
    await idle(folder, tab, other);
    await writeFile(folder, "b.md", "在 Obsidian 改的");
    releaseEach();
    await idle(folder, tab, other);

    other.look();

    await expect.poll(() => textOn(memory, "b.md")).toBe("在 Obsidian 改的");
  });

  test.each([
    ["a full sync", "新/c.md"],
    ["one received alone", "c.md"],
  ])(
    "a file another program changes while %s brings another down is found by the next look",
    async (_, raw) => {
      const { memory, server } = pushingServer({ "a.md": "甲", "b.md": "乙" });
      const folder = await newFolder();
      let due = false;
      const tab = await openTab(folder, {
        ...server,
        // Read, the file is coming down: a full sync has listed the folder already.
        read: async (path) => {
          if (due && path === raw) {
            due = false;
            await writeFile(folder, "b.md", "在 Obsidian 改的");
          }
          return server.read(path);
        },
      });
      await idle(folder, tab);
      due = true;
      await memory.asDevice("手機").create(notePath(raw), encodeUtf8("手機寫的"));
      await expect.poll(() => inFolder(folder, raw)).toBe("手機寫的");
      await idle(folder, tab);
      expect(await textOn(memory, "b.md")).toBe("乙");

      tab.look();

      await expect.poll(() => textOn(memory, "b.md")).toBe("在 Obsidian 改的");
    },
  );

  describe("a note saved, synced alone (單檔同步)", () => {
    test("again and again, and two notes at once, none is synced in full", async () => {
      const { memory, server, fullSyncs } = pushingServer({ "a.md": "甲", "b.md": "乙" });
      const folder = await newFolder();
      const tab = await openTab(folder, server);
      const before = fullSyncs();

      for (const text of ["一", "二", "三"]) {
        await Promise.all([
          save(tab.vault, "a.md", `甲${text}`),
          save(tab.vault, "b.md", `乙${text}`),
        ]);
        await idle(folder, tab);
      }

      expect(await textOn(memory, "a.md")).toBe("甲三");
      expect(await textOn(memory, "b.md")).toBe("乙三");
      expect(fullSyncs() - before).toBe(0);
    });

    test("a note another tab saved before is synced alone too", async () => {
      const { memory, server, fullSyncs, pushed } = pushingServer({ "a.md": "甲" });
      const folder = await newFolder();
      const tab = await openTab(folder, server);
      const other = await openTab(folder, server);
      const before = fullSyncs();
      await save(tab.vault, "a.md", "一");
      await expect.poll(pushed).toBe(2);
      await idle(folder, tab, other);

      await save(other.vault, "a.md", "二");
      await expect.poll(pushed).toBe(4);
      await idle(folder, tab, other);

      expect(await textOn(memory, "a.md")).toBe("二");
      expect(fullSyncs() - before).toBe(0);
    });

    test("another file changed outside Kushi meanwhile is still sent", async () => {
      const { memory, server } = pushingServer({ "a.md": "甲", "b.md": "乙" });
      const folder = await newFolder();
      const outside = { due: false };
      const tab = await openTab(folder, {
        ...server,
        write: async (...args) => {
          if (outside.due) await writeFile(folder, "b.md", "在 Obsidian 改的");
          outside.due = false;
          return server.write(...args);
        },
      });
      outside.due = true;
      await save(tab.vault, "a.md", "甲改");
      await idle(folder, tab);
      expect(await textOn(memory, "b.md")).toBe("乙");

      tab.look();

      await expect.poll(() => textOn(memory, "b.md")).toBe("在 Obsidian 改的");
    });

    test("saved again while it is sent, it waits (待送) until that is sent too", async () => {
      const { memory, server, fullSyncs } = pushingServer({ "a.md": "甲" });
      const folder = await newFolder();
      let onWrite: ((text: string) => Promise<void>) | undefined;
      const tab = await openTab(folder, {
        ...server,
        write: async (path, content, expected) => {
          const text = decodeUtf8(content);
          await onWrite?.(text._tag === "Ok" ? text.value : "");
          return server.write(path, content, expected);
        },
      });
      const before = fullSyncs();
      const pending: (readonly [string, number])[] = [];
      onWrite = async (text) => {
        pending.push([text, tab.vault.remote.pending()]);
        if (text === "第一版") await save(tab.vault, "a.md", "第二版");
      };

      await save(tab.vault, "a.md", "第一版");
      await expect.poll(() => textOn(memory, "a.md")).toBe("第二版");
      await idle(folder, tab);

      expect(pending).toEqual([
        ["第一版", 1],
        ["第二版", 1],
      ]);
      expect(tab.vault.remote.pending()).toBe(0);
      expect(fullSyncs() - before).toBe(0);
    });

    test("an answer lost on the way, the next sync finds it there, and makes no conflict copy", async () => {
      const { memory, server } = pushingServer({ "a.md": "甲" });
      const folder = await newFolder();
      let cut = false;
      const tab = await openTab(folder, {
        ...server,
        write: async (...args) => {
          const written = await server.write(...args);
          return cut ? err(new ServerUnreachable("no answer")) : written;
        },
      });
      cut = true;
      await save(tab.vault, "a.md", "甲改");
      await expect.poll(() => textOn(memory, "a.md")).toBe("甲改");
      cut = false;
      tab.vault.remote.retryNow?.();
      await idle(folder, tab);

      expect(await pathsOn(memory)).toEqual(["a.md"]);
      expect(tab.vault.remote.online()).toBe(true);
    });

    test("a full sync that failed is still owed after a note is saved", async () => {
      const { memory, server } = pushingServer({ "a.md": "甲", "b.md": "乙" });
      const folder = await newFolder();
      let cut = false;
      const tab = await openTab(folder, {
        ...server,
        list: async () => (cut ? err(new ServerUnreachable("offline")) : server.list()),
      });
      cut = true;
      await writeFile(folder, "b.md", "在 Obsidian 改的");
      tab.look();
      await expect.poll(() => tab.vault.remote.online()).toBe(false);
      cut = false;

      await save(tab.vault, "a.md", "甲改");

      await expect.poll(() => textOn(memory, "b.md")).toBe("在 Obsidian 改的");
      expect(await textOn(memory, "a.md")).toBe("甲改");
    });

    test("watched only while a note is sent alone, it hears of other devices from then on", async () => {
      const { memory, server, fullSyncs } = pushingServer({ "a.md": "甲", "b.md": "乙" });
      const folder = await newFolder();
      const sending = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<void>();
      const { vault, capabilities } = open(folder, {
        ...server,
        write: async (...args) => {
          sending.resolve();
          await gate.promise;
          return server.write(...args);
        },
      });
      await synced(vault);
      const before = fullSyncs();
      await save(vault, "a.md", "甲改");
      await sending.promise;
      const stop = capabilities.watch?.(() => undefined);
      await nextTask();
      gate.resolve();
      await expect.poll(() => vault.remote.pending()).toBe(0);

      await writeElsewhere(memory.asDevice("手機"), "b.md", "手機改的");

      await expect.poll(() => inFolder(folder, "b.md")).toBe("手機改的");
      expect(fullSyncs()).toBe(before);
      stop?.();
    });

    test("the server no longer knowing where this tab was, a save has it followed again", async () => {
      const { memory, server } = pushingServer({ "a.md": "甲", "b.md": "乙" });
      const folder = await newFolder();
      const tab = await openTab(folder, server);
      memory.forgetCursors();
      // It connects again after a second, and is told so.
      await new Promise((resolve) => setTimeout(resolve, 1200));

      await save(tab.vault, "a.md", "甲改");
      await idle(folder, tab);
      await writeElsewhere(memory.asDevice("手機"), "b.md", "手機改的");

      await expect.poll(() => inFolder(folder, "b.md")).toBe("手機改的");
    });
  });

  describe("a file changed, made or deleted, synced alone (單檔同步)", () => {
    const changes: Readonly<Record<string, (vault: Vault) => Promise<unknown>>> = {
      "a note saved": (vault) => save(vault, "工作/b.md", "乙改"),
      "a note made": (vault) => vault.createNote(notePath("工作/c.md"), "丙"),
      "an attachment made": (vault) => vault.createFile(notePath("圖.png"), encodeUtf8("圖")),
      "a note deleted": (vault) => moveToTrash(vault, notePath("工作/b.md")),
    };
    test.each(Object.entries(changes))("%s keeps what a full sync would", async (_, change) => {
      const { server, fullSyncs, pushed } = pushingServer({ "a.md": "甲", "工作/b.md": "乙" });
      const folder = await newFolder();
      const tab = await openTab(folder, server);
      const before = fullSyncs();
      await change(tab.vault);
      await expect.poll(pushed).toBe(1);
      await idle(folder, tab);
      expect(fullSyncs() - before).toBe(0);
      const alone = await keptOf(folder);

      tab.vault.remote.retryNow?.();
      await expect.poll(() => fullSyncs() - before).toBe(1);
      await idle(folder, tab);

      expect(alone).toEqual(await keptOf(folder));
    });

    test("a note deleted goes into both trashes, and one made again in its place is sent", async () => {
      const { memory, server, fullSyncs, pushed } = pushingServer({ "a.md": "甲", "b.md": "乙" });
      const folder = await newFolder();
      const tab = await openTab(folder, server);
      const other = await openTab(folder, server);
      const before = fullSyncs();

      await moveToTrash(tab.vault, notePath("b.md"));
      expect(tab.vault.remote.pending()).toBe(1);
      await expect.poll(pushed).toBe(2);
      await idle(folder, tab, other);
      expect(await inFolder(folder, ".trash/b.md")).toBe("乙");
      const trash = await memory.trash();
      expect(trash._tag === "Ok" && trash.value.map(({ path }) => path)).toEqual(["b.md"]);
      expect(other.told).toEqual(["b.md"]);

      await other.vault.createNote(notePath("b.md"), "乙");
      await expect.poll(pushed).toBe(4);
      await idle(folder, tab, other);
      // The version from before it was deleted is not what this tab goes by.
      await save(tab.vault, "b.md", "乙改");
      await expect.poll(pushed).toBe(6);
      await idle(folder, tab, other);

      expect(await textOn(memory, "b.md")).toBe("乙改");
      expect(fullSyncs() - before).toBe(0);
    });

    test("a note deleted here and changed on another device meanwhile comes back as it is there", async () => {
      const { memory, server, hold, release } = pushingServer({ "a.md": "甲", "b.md": "乙" });
      const folder = await newFolder();
      const tab = await openTab(folder, server);
      hold();
      await writeElsewhere(memory.asDevice("手機"), "b.md", "手機改的");

      await moveToTrash(tab.vault, notePath("b.md"));
      await expect.poll(() => inFolder(folder, "b.md")).toBe("手機改的");
      await idle(folder, tab);
      release();
      await idle(folder, tab);

      expect(await textOn(memory, "b.md")).toBe("手機改的");
      expect(await inFolder(folder, ".trash/b.md")).toBe("乙");
    });

    test("a note moved in Kushi keeps its history on the server, even to where one was just deleted", async () => {
      const { memory, server } = pushingServer({ "a.md": "甲", "b.md": "乙" });
      const folder = await newFolder();
      const tab = await openTab(folder, server);
      const history = async (raw: string) => {
        const read = await memory.history(notePath(raw));
        return read._tag === "Ok" ? read.value.map(({ id }) => id) : read.error;
      };
      await save(tab.vault, "a.md", "甲改");
      await idle(folder, tab);
      const before = await history("a.md");
      expect(before).toHaveLength(2);

      await moveToTrash(tab.vault, notePath("b.md"));
      const version = await tab.vault.readVersion(notePath("a.md"));
      if (version._tag === "Err") return panic("a.md is not in the folder");
      await tab.vault.moveFile(notePath("a.md"), notePath("c.md"), version.value);
      await idle(folder, tab);

      expect(await pathsOn(memory)).toEqual(["c.md"]);
      expect(await history("c.md")).toEqual(before);
      return undefined;
    });

    test("a note made where one was deleted, then moved, is not taken for one deleted", async () => {
      const { memory, server } = pushingServer({ "a.md": "甲", "b.md": "乙" });
      const folder = await newFolder();
      const tab = await openTab(folder, server);
      await moveToTrash(tab.vault, notePath("b.md"));
      await tab.vault.createNote(notePath("b.md"), "新的");
      await idle(folder, tab);
      const before = await memory.history(notePath("b.md"));

      const version = await tab.vault.readVersion(notePath("b.md"));
      if (version._tag === "Err") return panic("b.md is not in the folder");
      await tab.vault.moveFile(notePath("b.md"), notePath("c.md"), version.value);
      await idle(folder, tab);

      expect(await pathsOn(memory)).toEqual(["a.md", "c.md"]);
      expect(before).toMatchObject({ _tag: "Ok" });
      expect(await memory.history(notePath("c.md"))).toEqual(before);
      return undefined;
    });
  });

  describe("a file another device changed, received alone (單檔同步)", () => {
    /** `folder` as a tab has it, counting the times it is walked whole. */
    const countingWalks = async (folder: FileSystemDirectoryHandle) => {
      const { own } = await breakable(folder);
      const walks = { count: 0 };
      Object.defineProperty(own, "values", {
        value: () => {
          walks.count += 1;
          return folder.values();
        },
      });
      return { own, walks };
    };

    const deleteElsewhere = async (server: ServerVault, raw: string) => {
      const read = await server.read(notePath(raw));
      if (read._tag === "Err") return panic(`${raw} is not on the server`, read.error);
      return server.deleteFile(notePath(raw), read.value.version);
    };

    const kinds: Readonly<
      Record<string, { change: (phone: ServerVault) => Promise<unknown>; raw: string; now: string }>
    > = {
      modified: {
        change: (phone) => writeElsewhere(phone, "工作/b.md", "手機改的"),
        raw: "工作/b.md",
        now: "手機改的",
      },
      made: {
        change: (phone) => phone.create(notePath("工作/新.md"), encodeUtf8("手機寫的")),
        raw: "工作/新.md",
        now: "手機寫的",
      },
      deleted: {
        change: (phone) => deleteElsewhere(phone, "工作/b.md"),
        raw: "工作/b.md",
        now: "FileNotFound",
      },
    };
    test.each(Object.entries(kinds))(
      "%s, neither side is listed, the screen is told, and all is kept as by a full sync",
      async (_, { change, raw, now }) => {
        const { memory, server, fullSyncs } = pushingServer({ "a.md": "甲", "工作/b.md": "乙" });
        const folder = await newFolder();
        const { own, walks } = await countingWalks(folder);
        const tab = await openTab(own, server);
        const before = { syncs: fullSyncs(), walks: walks.count };

        await change(memory.asDevice("手機"));
        await expect.poll(() => tab.told).toEqual([raw]);
        await idle(folder, tab);

        expect(await inFolder(folder, raw)).toBe(now);
        expect({ syncs: fullSyncs(), walks: walks.count }).toEqual(before);
        expect((await listedFile(tab.vault, raw)) !== undefined).toBe(now !== "FileNotFound");

        const alone = await keptOf(folder);
        // The next look finds nothing changed outside Kushi.
        tab.look();
        await idle(folder, tab);
        expect(walks.count).toBeGreaterThan(before.walks);
        expect(fullSyncs()).toBe(before.syncs);

        tab.vault.remote.retryNow?.();
        await expect.poll(fullSyncs).toBe(before.syncs + 1);
        await idle(folder, tab);
        expect(alone).toEqual(await keptOf(folder));
      },
    );

    test("with two tabs, one takes it in, and both show it", async () => {
      const { memory, server, fullSyncs } = pushingServer({ "a.md": "甲" });
      const folder = await newFolder();
      const tab = await openTab(folder, server);
      const other = await openTab(folder, server);
      await idle(folder, tab, other);
      const before = fullSyncs();

      await writeElsewhere(memory.asDevice("手機"), "a.md", "手機改的");
      await expect.poll(() => [tab.told, other.told]).toEqual([["a.md"], ["a.md"]]);
      await idle(folder, tab, other);

      expect(await inFolder(folder, "a.md")).toBe("手機改的");
      expect(fullSyncs()).toBe(before);
    });

    test("saved again as it was, both of two tabs show the new time", async () => {
      const { memory, server, fullSyncs } = pushingServer({ "a.md": "甲" });
      const folder = await newFolder();
      const tab = await openTab(folder, server);
      const other = await openTab(folder, server);
      await idle(folder, tab, other);
      const before = fullSyncs();

      const written = await writeElsewhere(memory.asDevice("手機"), "a.md", "甲");
      if (written._tag === "Err") return panic("a.md cannot be written", written.error);
      await expect.poll(() => [tab.told, other.told]).toEqual([["a.md"], ["a.md"]]);

      const { modifiedAt } = written.value;
      expect(modifiedAt).toBeDefined();
      expect(await timeOf(tab.vault, "a.md")).toBe(modifiedAt);
      expect(await timeOf(other.vault, "a.md")).toBe(modifiedAt);
      expect(fullSyncs()).toBe(before);
      return undefined;
    });

    test("then changed here, it is sent alone", async () => {
      const { memory, server, fullSyncs } = pushingServer({ "a.md": "甲" });
      const folder = await newFolder();
      const tab = await openTab(folder, server);
      const before = fullSyncs();
      await writeElsewhere(memory.asDevice("手機"), "a.md", "手機改的");
      await expect.poll(() => tab.told).toEqual(["a.md"]);

      await save(tab.vault, "a.md", "這裡再改");
      await idle(folder, tab);

      expect(await textOn(memory, "a.md")).toBe("這裡再改");
      expect(await pathsOn(memory)).toEqual(["a.md"]);
      expect(fullSyncs()).toBe(before);
    });

    /** The texts in `folder` and on `server`, of a.md and of its conflict copies. */
    const textsKept = async (folder: FileSystemDirectoryHandle, server: ServerVault) => {
      const paths = (await pathsOn(server)).toSorted((one) => (one === "a.md" ? -1 : 1));
      return {
        folder: await Promise.all(paths.map((path) => inFolder(folder, path))),
        server: await Promise.all(paths.map((path) => textOn(server, path))),
      };
    };
    /** Both kept: another device's text at a.md, and `here` in a conflict copy. */
    const both = (here: string) => ({ folder: ["手機改的", here], server: ["手機改的", here] });

    test("changed by another program too, both are kept", async () => {
      const { memory, server } = pushingServer({ "a.md": "甲" });
      const folder = await newFolder();
      await openTab(folder, server);
      await writeFile(folder, "a.md", "在 Obsidian 改的");

      await writeElsewhere(memory.asDevice("手機"), "a.md", "手機改的");

      await expect.poll(() => textsKept(folder, memory)).toEqual(both("在 Obsidian 改的"));
    });

    test("changed by another program while it comes down, both are kept", async () => {
      const { memory, server } = pushingServer({ "a.md": "甲" });
      const folder = await newFolder();
      let due = false;
      await openTab(folder, {
        ...server,
        read: async (path) => {
          const read = await server.read(path);
          if (due) await writeFile(folder, "a.md", "在 Obsidian 改的");
          due = false;
          return read;
        },
      });
      due = true;

      await writeElsewhere(memory.asDevice("手機"), "a.md", "手機改的");

      await expect.poll(() => textsKept(folder, memory)).toEqual(both("在 Obsidian 改的"));
    });

    test("being saved in Kushi right then, both are kept", async () => {
      const { memory, server } = pushingServer({ "a.md": "甲" });
      const folder = await newFolder();
      const { own, slowNextSave, saving, letSave } = await savingSlowly(folder);
      const tab = await openTab(own, server);
      slowNextSave();
      const saved = save(tab.vault, "a.md", "這裡存的");
      await saving;

      await writeElsewhere(memory.asDevice("手機"), "a.md", "手機改的");
      // Time enough for it to come down, were it not to wait for the save.
      await new Promise((resolve) => setTimeout(resolve, 300));
      letSave();
      await saved;

      await expect.poll(() => textsKept(folder, memory)).toEqual(both("這裡存的"));
    });

    test("being saved in Kushi while a full sync brings it down, both are kept", async () => {
      const { memory, server, hold } = pushingServer({ "a.md": "甲" });
      const folder = await newFolder();
      const { own, slowNextSave, saving, letSave } = await savingSlowly(folder);
      const tab = await openTab(own, server);
      // Not told of by a push: the full sync finds it.
      hold();
      await writeElsewhere(memory.asDevice("手機"), "a.md", "手機改的");
      slowNextSave();
      const saved = save(tab.vault, "a.md", "這裡存的");
      await saving;

      tab.vault.remote.retryNow?.();
      // Time enough for it to come down, were it not to wait for the save.
      await new Promise((resolve) => setTimeout(resolve, 300));
      letSave();
      await saved;

      await expect.poll(() => textsKept(folder, memory)).toEqual(both("這裡存的"));
    });

    test("a full sync that failed is still owed after it", async () => {
      const { memory, server } = pushingServer({ "a.md": "甲", "b.md": "乙" });
      const folder = await newFolder();
      let cut = false;
      const tab = await openTab(folder, {
        ...server,
        list: async () => (cut ? err(new ServerUnreachable("offline")) : server.list()),
      });
      cut = true;
      await writeFile(folder, "b.md", "在 Obsidian 改的");
      tab.look();
      await expect.poll(() => tab.vault.remote.online()).toBe(false);
      cut = false;

      await writeElsewhere(memory.asDevice("手機"), "a.md", "手機改的");

      await expect.poll(() => textOn(memory, "b.md")).toBe("在 Obsidian 改的");
      expect(await inFolder(folder, "a.md")).toBe("手機改的");
    });

    test("moved elsewhere, everything syncs", async () => {
      const { memory, server } = pushingServer({ "a.md": "甲", "b.md": "乙" });
      const folder = await newFolder();
      await openTab(folder, server);
      const phone = memory.asDevice("手機");

      await phone.move(notePath("a.md"), notePath("c.md"), { links: "rewrite" });

      await expect.poll(() => inFolder(folder, "c.md")).toBe("甲");
      await expect.poll(() => inFolder(folder, "a.md")).toBe("FileNotFound");
    });

    test("a state that could not be kept after it was written loses nothing", async () => {
      const { memory, server } = pushingServer({ "a.md": "甲" });
      const folder = await newFolder();
      const { own, state } = await breakable(folder);
      let breaks = false;
      // Once a.md is written, `.kushi/` cannot be.
      Object.defineProperty(own, "getFileHandle", {
        value: async (name: string, options?: FileSystemGetFileOptions) => {
          const handle = await folder.getFileHandle(name, options);
          if (!breaks) return handle;
          Object.defineProperty(handle, "createWritable", {
            value: async () => {
              const writable = await (await folder.getFileHandle(name)).createWritable();
              Object.defineProperty(writable, "close", {
                value: async () => {
                  await WritableStream.prototype.close.call(writable);
                  state.broken = breaks;
                },
              });
              return writable;
            },
          });
          return handle;
        },
      });
      const tab = await openTab(own, server);
      breaks = true;
      await writeElsewhere(memory.asDevice("手機"), "a.md", "手機改的");
      await expect.poll(() => inFolder(folder, "a.md")).toBe("手機改的");
      await expect.poll(() => tab.told).toContain("a.md");
      expect(state.failures).toBeGreaterThan(0);
      breaks = false;
      state.broken = false;

      tab.vault.remote.retryNow?.();
      await idle(folder, tab);
      await save(tab.vault, "a.md", "這裡再改");
      await idle(folder, tab);

      expect(await textOn(memory, "a.md")).toBe("這裡再改");
      expect(await pathsOn(memory)).toEqual(["a.md"]);
    });
  });

  describe("the tasks file (任務庫) changed here and on another device", () => {
    const withTask = (text: string | undefined, title: string, minute: number) =>
      edited(text, { task: title, changeId: `made-${title}`, set: { title }, minute });
    const hotel = withTask(undefined, "訂旅館", 0);

    /** The tasks in `folder` and on `server`, and every file on `server`. */
    const tasksKept = async (folder: FileSystemDirectoryHandle, server: ServerVault) => ({
      here: tasksIn(await inFolder(folder, taskStorePath)),
      there: tasksIn(await textOn(server, taskStorePath)),
      paths: await pathsOn(server),
    });
    const all = ["訂旅館", "買票", "打包"];
    const merged = { here: all, there: all, paths: [taskStorePath] };

    /** `folder` as a tab has it, whose next save of the tasks file, once begun (`saving`), ends on `letSave`. */
    const savingTasksSlowly = async (folder: FileSystemDirectoryHandle) => {
      const scratch = await (await navigator.storage.getDirectory()).getDirectoryHandle(SCRATCH);
      const own = await scratch.getDirectoryHandle(folder.name);
      const { promise: released, resolve: letSave } = Promise.withResolvers<void>();
      const { promise: saving, resolve: begun } = Promise.withResolvers<void>();
      const state = { slow: false };
      const slowly = async (name: string, options?: FileSystemGetDirectoryOptions) => {
        const kushi = await folder.getDirectoryHandle(name, options);
        if (name !== ".kushi") return kushi;
        const getFileHandle = kushi.getFileHandle.bind(kushi);
        Object.defineProperty(kushi, "getFileHandle", {
          value: async (file: string, how?: FileSystemGetFileOptions) => {
            const handle = await getFileHandle(file, how);
            if (!state.slow || file !== "tasks.json") return handle;
            const createWritable = handle.createWritable.bind(handle);
            Object.defineProperty(handle, "createWritable", {
              value: async () => {
                state.slow = false;
                begun();
                await released;
                return createWritable();
              },
            });
            return handle;
          },
        });
        return kushi;
      };
      Object.defineProperty(own, "getDirectoryHandle", { value: slowly });
      const slowNextSave = () => {
        state.slow = true;
      };
      return { own, slowNextSave, saving, letSave };
    };

    test("is merged on both, with no conflict copy, and the screen is told", async () => {
      const { memory, server } = pushingServer({ [taskStorePath]: hotel });
      const folder = await newFolder();
      const tab = await openTab(folder, server);
      await writeElsewhere(memory.asDevice("手機"), taskStorePath, withTask(hotel, "打包", 20));

      await save(tab.vault, taskStorePath, withTask(hotel, "買票", 10));

      await expect.poll(() => tasksKept(folder, memory)).toEqual(merged);
      await idle(folder, tab);
      expect(tab.told).toContain(taskStorePath);
      expect(tab.vault.remote.unsynced?.()).toEqual([]);
    });

    test("being saved in another tab right as it comes down, loses neither", async () => {
      const { memory, server } = pushingServer({ [taskStorePath]: hotel });
      const folder = await newFolder();
      const tab = await openTab(folder, server);
      const { own, slowNextSave, saving, letSave } = await savingTasksSlowly(folder);
      const other = await openTab(own, server);
      slowNextSave();
      const saved = save(other.vault, taskStorePath, withTask(hotel, "買票", 10));
      await saving;

      await writeElsewhere(memory.asDevice("手機"), taskStorePath, withTask(hotel, "打包", 20));
      // Time enough for it to come down in the first tab, were it not to wait for the save.
      await new Promise((resolve) => setTimeout(resolve, 300));
      letSave();
      await saved;

      await expect.poll(() => tasksKept(folder, memory)).toEqual(merged);
      await idle(folder, tab, other);
      expect(await tasksKept(folder, memory)).toEqual(merged);
    });
  });

  describe("coming back to Kushi, the server followed anew (重新連線補收)", () => {
    test("a change missed on a half-open connection comes in, nothing listed", async () => {
      const { memory, server, fullSyncs, goSilent } = pushingServer({ "a.md": "甲", "b.md": "乙" });
      const folder = await newFolder();
      const tab = await openTab(folder, server);
      const before = fullSyncs();
      goSilent();
      await writeElsewhere(memory.asDevice("手機"), "b.md", "手機改的");
      await save(tab.vault, "a.md", "甲改");
      await idle(folder, tab);
      expect(await inFolder(folder, "b.md")).toBe("乙");

      tab.look();

      await expect.poll(() => inFolder(folder, "b.md")).toBe("手機改的");
      await idle(folder, tab);
      expect(await inFolder(folder, "a.md")).toBe("甲改");
      expect(tab.told).toEqual(["b.md"]);
      expect(fullSyncs()).toBe(before);
      expect(memory.subscribers()).toBe(1);
      // And what is changed from then on.
      await writeElsewhere(memory.asDevice("手機"), "b.md", "手機再改");
      await expect.poll(() => inFolder(folder, "b.md")).toBe("手機再改");
    });

    /** Waits until what coming back to Kushi calls for has begun, had it been going to. */
    const cameBack = () => new Promise((resolve) => setTimeout(resolve, 300));

    test("told of by focus and visibilitychange together, it subscribes once", async () => {
      const { memory, server, subscriptions } = pushingServer({ "a.md": "甲" });
      const folder = await newFolder();
      const events = new EventTarget();
      const tab = await openTab(folder, server, { events });
      expect(subscriptions()).toBe(1);

      events.dispatchEvent(new Event("visibilitychange"));
      await nextTask();
      events.dispatchEvent(new Event("focus"));
      await cameBack();
      await idle(folder, tab);

      expect(subscriptions()).toBe(2);
      expect(memory.subscribers()).toBe(1);
    });

    test("a note renamed here while the connection was half open does not sync in full again", async () => {
      const { server, fullSyncs, goSilent, subscriptions } = pushingServer({ "a.md": "甲" });
      const folder = await newFolder();
      const tab = await openTab(folder, server);
      goSilent();
      const renamed = await tab.rename("a.md", "b.md");
      expect(renamed?._tag).toBe("Ok");
      await idle(folder, tab);
      const before = { syncs: fullSyncs(), subscriptions: subscriptions() };

      tab.look();
      await expect.poll(subscriptions).toBe(before.subscriptions + 1);
      await cameBack();
      await idle(folder, tab);

      expect(fullSyncs()).toBe(before.syncs);
      expect(await inFolder(folder, "b.md")).toBe("甲");
    });

    /** `server`, each of whose subscriptions `answer` may hold back or refuse, told which it is. */
    const answering = (
      server: ServerVault,
      answer: (nth: number) => Promise<Awaited<ReturnType<ServerVault["subscribe"]>> | undefined>,
    ): ServerVault => {
      let count = 0;
      return {
        ...server,
        subscribe: async (...args) => {
          count += 1;
          return (await answer(count)) ?? server.subscribe(...args);
        },
      };
    };

    test.each(["made", "refused"])(
      "while a connection is being made, another is at once, and the first, %s late, changes nothing",
      async (late) => {
        const { memory, server, fullSyncs } = pushingServer({ "a.md": "甲", "b.md": "乙" });
        const folder = await newFolder();
        const first = Promise.withResolvers<void>();
        const tab = await openTab(
          folder,
          answering(server, async (nth) => {
            if (nth > 1) return undefined;
            await first.promise;
            return late === "refused" ? err(new CursorExpired("0")) : undefined;
          }),
        );
        const before = fullSyncs();
        await writeElsewhere(memory.asDevice("手機"), "b.md", "手機改的");

        tab.look();
        await expect.poll(() => inFolder(folder, "b.md")).toBe("手機改的");
        first.resolve();
        await nextTask();
        await idle(folder, tab);
        expect(memory.subscribers()).toBe(1);

        // Still followed, and dropped as one when coming back again.
        tab.look();
        await cameBack();
        await idle(folder, tab);
        await writeElsewhere(memory.asDevice("手機"), "a.md", "手機也改");
        await expect.poll(() => inFolder(folder, "a.md")).toBe("手機也改");
        expect(memory.subscribers()).toBe(1);
        expect(fullSyncs()).toBe(before);
      },
    );

    test("while it waits to connect again, it is tried at once, and the wait makes no second", async () => {
      const { memory, server, fullSyncs, subscriptions } = pushingServer({ "a.md": "甲" });
      const folder = await newFolder();
      let offline = true;
      let refusals = 0;
      const tab = await openTab(
        folder,
        answering(server, async () => {
          if (!offline) return undefined;
          refusals += 1;
          return err(new ServerUnreachable("offline"));
        }),
      );
      const before = fullSyncs();
      // The first wait is of 1 s, the second of 2 s.
      await expect.poll(() => refusals, { timeout: 3000 }).toBe(2);
      await writeElsewhere(memory.asDevice("手機"), "a.md", "手機改的");
      offline = false;

      tab.look();
      await expect.poll(() => inFolder(folder, "a.md"), { timeout: 1000 }).toBe("手機改的");

      await new Promise((resolve) => setTimeout(resolve, 2200));
      expect(subscriptions()).toBe(1);
      expect(memory.subscribers()).toBe(1);
      expect(fullSyncs()).toBe(before);
    });

    test("the server no longer knowing where this tab was, it syncs in full once and follows from there", async () => {
      const { memory, server, fullSyncs, goSilent } = pushingServer({ "a.md": "甲", "b.md": "乙" });
      const folder = await newFolder();
      let expired = false;
      const tab = await openTab(
        folder,
        answering(server, async () => {
          if (!expired) return undefined;
          expired = false;
          return err(new CursorExpired("0"));
        }),
      );
      const before = fullSyncs();
      goSilent();
      await writeElsewhere(memory.asDevice("手機"), "b.md", "手機改的");
      expired = true;

      tab.look();
      await expect.poll(() => inFolder(folder, "b.md")).toBe("手機改的");
      await idle(folder, tab);
      expect(fullSyncs()).toBe(before + 1);

      await writeElsewhere(memory.asDevice("手機"), "a.md", "手機也改");
      await expect.poll(() => inFolder(folder, "a.md")).toBe("手機也改");
      expect(fullSyncs()).toBe(before + 1);
      expect(memory.subscribers()).toBe(1);
    });

    test("no longer followed, the server having forgotten the cursor before, it syncs in full and follows again", async () => {
      const { memory, server, fullSyncs } = pushingServer({ "a.md": "甲" });
      const folder = await newFolder();
      const tab = await openTab(folder, server);
      const before = fullSyncs();
      memory.forgetCursors();
      // It connects again after a second, and is told so.
      await new Promise((resolve) => setTimeout(resolve, 1200));
      expect(memory.subscribers()).toBe(0);

      tab.look();
      await expect.poll(() => memory.subscribers()).toBe(1);
      await idle(folder, tab);
      await writeElsewhere(memory.asDevice("手機"), "a.md", "手機改的");

      await expect.poll(() => inFolder(folder, "a.md")).toBe("手機改的");
      expect(fullSyncs()).toBe(before + 1);
    });

    test("during the first sync, it waits for that, which is the only one", async () => {
      const { memory, server, fullSyncs, subscriptions } = pushingServer({ "a.md": "甲" });
      const folder = await newFolder();
      const events = new EventTarget();
      const reading = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<void>();
      const { vault, capabilities } = open(
        folder,
        {
          ...server,
          read: async (path) => {
            reading.resolve();
            await gate.promise;
            return server.read(path);
          },
        },
        { events },
      );
      const stop = capabilities.watch?.(() => undefined);
      await reading.promise;

      events.dispatchEvent(new Event("focus"));
      await cameBack();
      expect(subscriptions()).toBe(0);
      gate.resolve();
      await synced(vault);
      await cameBack();

      expect(fullSyncs()).toBe(1);
      expect(subscriptions()).toBe(1);
      expect(memory.subscribers()).toBe(1);
      stop?.();
    });

    test.each(["no longer watched", "stopped (停止同步)"])(
      "%s right after, it follows nothing",
      async (ending) => {
        const { memory, server, subscriptions } = pushingServer({ "a.md": "甲" });
        const folder = await newFolder();
        const events = new EventTarget();
        const copy = open(folder, server, {
          events,
          stopSync: async () => {
            const removed = await removeLocalState(folder);
            return removed._tag === "Ok" ? ok(copy) : err(new StopSyncFailed(removed.error));
          },
        });
        const unwatch = copy.capabilities.watch?.(() => undefined);
        await synced(copy.vault);
        await expect.poll(() => memory.subscribers()).toBe(1);

        events.dispatchEvent(new Event("focus"));
        if (ending === "no longer watched") unwatch?.();
        else await copy.vault.remote.stopSync?.("opened");
        await cameBack();
        events.dispatchEvent(new Event("focus"));
        await cameBack();

        expect(memory.subscribers()).toBe(0);
        expect(subscriptions()).toBe(1);
      },
    );
  });

  test("a file left unsynced (沒同步的檔案) that another tab then syncs is no longer listed here", async () => {
    const { memory, server, fullSyncs } = pushingServer({ "a.md": "甲" });
    const limited: ServerVault = {
      ...server,
      create: async (path, content, ...rest) =>
        content.byteLength > 10
          ? err(new TooLarge(path, 10))
          : server.create(path, content, ...rest),
    };
    const folder = await newFolder();
    await writeFile(folder, "b.md", "超過上限的一篇筆記");
    const tab = await openTab(folder, limited);
    const other = await openTab(folder, limited);
    const listed = ({ vault }: Tab) => vault.remote.unsynced?.().map(({ path }) => path);
    expect([listed(tab), listed(other)]).toEqual([["b.md"], ["b.md"]]);
    const before = fullSyncs();
    let shown = listed(other);
    other.vault.remote.subscribe(() => {
      shown = listed(other);
    });

    await writeFile(folder, "b.md", "短");
    tab.look();

    await expect.poll(() => textOn(memory, "b.md")).toBe("短");
    await expect.poll(() => shown).toEqual([]);
    await idle(folder, tab, other);
    expect(listed(tab)).toEqual([]);
    expect(fullSyncs() - before).toBe(1);
  });

  describe("a large batch, synced in full to tell how far it has gone", () => {
    /** `count` new files, by path. */
    const newFiles = (count: number) =>
      Array.from({ length: count }, (_, index) => `新${index}.md`);

    /** The totals of files `vault` tells it is going through, as the top bar would show them. */
    const totalsOf = (vault: RemoteVault) => {
      const totals = new Set<number>();
      vault.remote.subscribe(() => {
        const total = vault.remote.transfer?.()?.total;
        if (total !== undefined) totals.add(total);
      });
      return totals;
    };

    test.each([
      [19, 0, []],
      [20, 1, [20]],
    ])("%i files made in Kushi: %i full syncs", async (count, syncs, told) => {
      const { memory, server, fullSyncs, pushed } = pushingServer({ "a.md": "甲" });
      const folder = await newFolder();
      const tab = await openTab(folder, server, { syncDelay: 300 });
      const totals = totalsOf(tab.vault);
      const before = fullSyncs();

      await Promise.all(newFiles(count).map((raw) => tab.vault.createNote(notePath(raw), raw)));
      await expect.poll(pushed, { timeout: 5000 }).toBe(count);
      await idle(folder, tab);

      expect(await pathsOn(memory)).toHaveLength(count + 1);
      expect(fullSyncs() - before).toBe(syncs);
      expect([...totals]).toEqual(told);
    });

    test.each([
      [19, 0, []],
      [20, 1, [20]],
    ])("%i files made on another device: %i full syncs", async (count, syncs, told) => {
      const { memory, server, fullSyncs, hold, heldBack, release } = pushingServer({
        "a.md": "甲",
      });
      const folder = await newFolder();
      const tab = await openTab(folder, server);
      const totals = totalsOf(tab.vault);
      const before = fullSyncs();
      hold();
      const phone = memory.asDevice("手機");
      for (const raw of newFiles(count)) await phone.create(notePath(raw), encodeUtf8(raw));
      await expect.poll(heldBack).toBe(count);

      release();
      await expect.poll(() => tab.told.length, { timeout: 5000 }).toBe(count);
      await idle(folder, tab);

      expect(await inFolder(folder, `新${count - 1}.md`)).toBe(`新${count - 1}.md`);
      expect(fullSyncs() - before).toBe(syncs);
      expect([...totals]).toEqual(told);
    });
  });

  test("a save another tab sent, this one's sync having failed, no longer waits (待送) here", async () => {
    const { memory, server } = pushingServer({ "a.md": "甲" });
    const folder = await newFolder();
    const tab = await openTab(folder, server);
    const { own, state } = await breakable(folder);
    const failing = await openTab(own, server);
    state.broken = true;
    await save(failing.vault, "a.md", "甲改");
    await expect.poll(() => state.failures).toBeGreaterThan(0);
    await expect.poll(() => failing.vault.remote.syncing()).toBe(false);
    expect(failing.vault.remote.pending()).toBe(1);
    state.broken = false;

    tab.look();

    await expect.poll(() => textOn(memory, "a.md")).toBe("甲改");
    await expect.poll(() => failing.vault.remote.pending()).toBe(0);
  });

  test("a file a full sync had to leave for the next waits (待送) until that", async () => {
    const { memory, server } = pushingServer({ "a.md": "甲" });
    const folder = await newFolder();
    // Once as it is sent alone, and once in the full sync that then runs.
    let refusals = 2;
    const tab = await openTab(folder, {
      ...server,
      create: async (path, ...rest) => {
        if (refusals === 0) return server.create(path, ...rest);
        refusals -= 1;
        return path === "b.md" ? err(new AlreadyExists(path)) : server.create(path, ...rest);
      },
    });
    await tab.vault.createNote(notePath("b.md"), "乙");
    await expect.poll(() => refusals).toBe(0);
    await expect.poll(() => tab.vault.remote.syncing()).toBe(false);
    expect(tab.vault.remote.pending()).toBe(1);

    tab.vault.remote.retryNow?.();

    await expect.poll(() => tab.vault.remote.pending()).toBe(0);
    expect(await textOn(memory, "b.md")).toBe("乙");
  });

  test("a state that could not be kept after the server took a save loses nothing", async () => {
    const { memory, server } = pushingServer({ "a.md": "甲" });
    const folder = await newFolder();
    const { own, state } = await breakable(folder);
    let breaks = false;
    const tab = await openTab(own, {
      ...server,
      write: async (...args) => {
        const written = await memory.write(...args);
        state.broken = breaks;
        return written;
      },
    });
    breaks = true;
    await save(tab.vault, "a.md", "一");
    await expect.poll(() => state.failures).toBeGreaterThan(0);
    await expect.poll(() => tab.vault.remote.syncing()).toBe(false);
    expect(tab.vault.remote.pending()).toBe(1);
    breaks = false;
    state.broken = false;

    tab.vault.remote.retryNow?.();
    await idle(folder, tab);
    await save(tab.vault, "a.md", "二");
    await idle(folder, tab);

    expect(await textOn(memory, "a.md")).toBe("二");
    expect(await pathsOn(memory)).toEqual(["a.md"]);
  });

  describe("what the server took, but no sync got to keep in the folder", () => {
    /** A watched tab whose server, while cut off, takes deletes and new files but never answers. */
    const openCutOff = async (files: Record<string, string>) => {
      const pushing = pushingServer(files);
      const { memory, server } = pushing;
      const line = { cut: false };
      const lost = <T>(answer: T) => (line.cut ? err(new ServerUnreachable("no answer")) : answer);
      const folder = await newFolder();
      const tab = await openTab(folder, {
        ...server,
        list: async () => lost(await server.list()),
        create: async (...args) => lost(await server.create(...args)),
        deleteFile: async (...args) => lost(await server.deleteFile(...args)),
      });
      pushing.hold();
      line.cut = true;
      const syncEnded = () => expect.poll(() => tab.vault.remote.syncing()).toBe(false);
      const move = async (from: string, to: string) => {
        const version = await tab.vault.readVersion(notePath(from));
        if (version._tag === "Err") return panic(`${from} is not in the folder`);
        return tab.vault.moveFile(notePath(from), notePath(to), version.value);
      };
      return { ...pushing, memory, folder, tab, line, syncEnded, move };
    };
    /** How the tab, in reach of the server again, comes upon what the server took. */
    const finds = [["by a full sync"], ["by the server's push"]] as const;

    test.each(finds)("a note deleted and put back stays, found %s", async (how) => {
      const { memory, folder, tab, line, release, syncEnded, move } = await openCutOff({
        "a.md": "甲",
        "b.md": "乙",
      });
      await moveToTrash(tab.vault, notePath("b.md"));
      await expect.poll(() => pathsOn(memory)).toEqual(["a.md"]);
      await syncEnded();
      await move(".trash/b.md", "b.md");
      await syncEnded();

      line.cut = false;
      if (how === "by the server's push") release();
      else tab.vault.remote.retryNow?.();
      await idle(folder, tab);

      expect(await inFolder(folder, "b.md")).toBe("乙");
      expect(await filesOn(memory)).toEqual({ "a.md": "甲", "b.md": "乙" });
    });

    test.each(finds)("a note made and deleted does not come back, found %s", async (how) => {
      const { memory, folder, tab, line, release, syncEnded } = await openCutOff({ "a.md": "甲" });
      await tab.vault.createNote(notePath("b.md"), "乙");
      await expect.poll(() => pathsOn(memory)).toEqual(["a.md", "b.md"]);
      await syncEnded();
      await moveToTrash(tab.vault, notePath("b.md"));
      await syncEnded();

      line.cut = false;
      if (how === "by the server's push") release();
      else tab.vault.remote.retryNow?.();
      await idle(folder, tab);

      expect(await inFolder(folder, "b.md")).toBe("FileNotFound");
      expect(await filesOn(memory)).toEqual({ "a.md": "甲" });
    });
  });
});

describe("what the Diagnostic Log (診斷紀錄) is told of a Local Copy's syncs", () => {
  /** `expect.poll` for what waits on real files: longer than its second, as `synced` does. */
  const soon = <T>(read: () => T | Promise<T>) => expect.poll(read, { timeout: 5000 });
  /** A log in memory, by a clock that moves only when the test says. */
  const newLog = () => {
    const clock = createManualClock();
    const elapsed = () => clock.now().getTime();
    const recorder = createMemoryRecorder({ clock: { now: elapsed, elapsed } });
    const log = createSyncLog({ recorder, elapsed, after: clock.after });
    return {
      log,
      advance: clock.advance,
      events: recorder.events,
      of: (tag: DiagnosticEvent["_tag"]) => recorder.events.filter((event) => event._tag === tag),
      syncs: () => recorder.events.flatMap((event) => (event._tag === "Sync" ? [event] : [])),
    };
  };
  const textThere = async (server: ServerVault, raw: string, text: string) => {
    const read = await server.read(notePath(raw));
    if (read._tag === "Err") return panic(`${raw} is not on the server`);
    return server.write(notePath(raw), encodeUtf8(text), read.value.version);
  };

  test("the first sync, one after a save, and one of what the server pushed, each with why", async () => {
    const memory = createMemoryServerVault({ files: { "a.md": "甲", "b.md": "乙" } });
    const { log, of, syncs } = newLog();
    const operations: string[] = [];
    const { vault, capabilities } = open(await newFolder(), memory, {
      log,
      serverFor: (operation) => {
        operations.push(operation);
        return memory;
      },
    });
    onTestFinished(capabilities.watch?.(() => undefined) ?? (() => undefined));
    await synced(vault);
    expect(of("SyncStarted")).toMatchObject([{ scope: "full", triggers: ["open"] }]);
    expect(syncs()).toMatchObject([
      { scope: "full", triggers: ["open"], outcome: "ok", downloaded: 2, files: 2 },
    ]);
    // No hash was known yet: nothing was in the folder.
    expect(syncs()[0]).toMatchObject({ hashCacheHits: 0 });
    expect(Object.keys(syncs()[0]?.steps ?? {})).toEqual(
      expect.arrayContaining(["lock", "readState", "listFolder", "listServer", "saveState"]),
    );

    await save(vault, "a.md", "甲改");
    await soon(() => syncs()).toHaveLength(2);
    expect(syncs()[1]).toMatchObject({
      scope: "files",
      triggers: ["save"],
      outcome: "ok",
      uploaded: 1,
      differing: 1,
    });

    await textThere(memory.asDevice("手機"), "b.md", "乙改");
    await soon(() => syncs()).toHaveLength(3);
    expect(syncs()[2]).toMatchObject({
      scope: "received",
      triggers: ["push"],
      outcome: "ok",
      downloaded: 1,
    });
    // The requests of each are asked as part of it.
    expect(operations).toEqual(expect.arrayContaining(syncs().map((each) => each.operation)));
  });

  test("why a sync of single files became a full one", async () => {
    const server = createMemoryServerVault({ files: { "a.md": "甲" } });
    const { log, syncs } = newLog();
    const { vault } = open(await newFolder(), server, { log });
    await synced(vault);

    await vault.createNote(notePath("新/b.md"), "乙");
    await soon(() => textOn(server, "新/b.md")).toBe("乙");
    await soon(() => syncs()).toHaveLength(3);

    expect(syncs().slice(1)).toMatchObject([
      { scope: "files", outcome: "needsFullSync", fullSyncReason: "newFolder" },
      { scope: "full", outcome: "ok", fullSyncReason: "newFolder", triggers: ["save"] },
    ]);
  });

  test("every trigger one sync answers, and how long it waited for its turn", async () => {
    const server = createMemoryServerVault({ files: { "a.md": "甲" } });
    const { log, of, syncs, advance } = newLog();
    const folder = await newFolder();
    const events = new EventTarget();
    let held: Promise<void> | undefined;
    const exclusively = async <T>(run: () => Promise<T>): Promise<T> => {
      await held;
      return run();
    };
    const { vault } = open(folder, server, { log, events, exclusively });
    await synced(vault);

    const { promise, resolve } = Promise.withResolvers<void>();
    held = promise;
    await save(vault, "a.md", "甲改");
    events.dispatchEvent(new Event("online"));
    vault.remote.retryNow?.();
    advance(40_000);
    // It waits for another tab, say, and is seen to.
    expect(of("SyncStalled")).toMatchObject([{ step: "lock" }]);
    resolve();

    await soon(() => syncs()).toHaveLength(2);
    expect(syncs()[1]).toMatchObject({
      scope: "full",
      triggers: ["save", "online", "manual"],
      steps: { lock: 40_000 },
    });
  });

  test("a change made by another program, and the look that found it", async () => {
    const server = createMemoryServerVault({ files: { "a.md": "甲" } });
    const { log, of, syncs } = newLog();
    const folder = await newFolder();
    const events = new EventTarget();
    const { vault, capabilities } = open(folder, server, { log, events });
    onTestFinished(capabilities.watch?.(() => undefined) ?? (() => undefined));
    await synced(vault);

    await writeFile(folder, "b.md", "乙");
    events.dispatchEvent(new Event("focus"));

    await soon(() => syncs()).toHaveLength(2);
    expect(syncs()[1]).toMatchObject({ scope: "full", triggers: ["return"], uploaded: 1 });
    expect(of("FolderLook")).toMatchObject([{ trigger: "return", changed: true }]);
  });

  test("a failure, then the retry", async () => {
    const memory = createMemoryServerVault({ files: { "a.md": "甲" } });
    const { log, syncs } = newLog();
    let offline = true;
    const server: ServerVault = {
      ...memory,
      list: async () => (offline ? err(new ServerUnreachable("offline")) : memory.list()),
    };
    open(await newFolder(), server, { log, retryEvery: 50 });
    await soon(() => syncs().length).toBeGreaterThan(1);
    offline = false;
    await soon(() => syncs().at(-1)?.outcome).toBe("ok");
    expect(syncs()[0]).toMatchObject({ outcome: "failed", error: "ServerUnreachable" });
    expect(syncs().at(-1)).toMatchObject({ triggers: ["retry"] });
  });

  /** A watched Local Copy synced once, whose turns under the lock after `hold` wait to be let go, or fail. */
  const holdingTurns = async (options: Partial<LocalCopyOptions> = {}) => {
    const told = newLog();
    const memory = createMemoryServerVault({ files: { "a.md": "甲" } });
    let held: Promise<void> | undefined;
    const copy = open(await newFolder(), memory, {
      log: told.log,
      exclusively: async (run) => {
        await held;
        return run();
      },
      ...options,
    });
    onTestFinished(copy.capabilities.watch?.(() => undefined) ?? (() => undefined));
    await synced(copy.vault);
    await soon(() => memory.subscribers()).toBe(1);
    const hold = () => {
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      held = promise;
      return { letGo: resolve, breakLock: () => reject(new RangeError("the lock broke")) };
    };
    /** Lets time pass until `count` syncs in all were told of as started: each waits over a second. */
    const startsTold = (count: number) =>
      soon(() => {
        told.advance(500);
        return told.of("SyncStarted").length;
      }).toBe(count);
    return { ...told, memory, copy, hold, startsTold };
  };
  /** The starts told of with no end told of. */
  const unended = (events: readonly DiagnosticEvent[]) => {
    const ended = new Set(events.flatMap((e) => (e._tag === "Sync" ? [e.operation] : [])));
    return events.filter((e) => e._tag === "SyncStarted" && !ended.has(e.operation));
  };

  test("a push of many files that waited long has an end, and the full sync in its place too", async () => {
    const { memory, hold, startsTold, events, syncs } = await holdingTurns();
    const { letGo } = hold();
    const phone = memory.asDevice("手機");
    // Follows the server after the Local Copy does: what it was told, that was too.
    let told = 0;
    const listed = await memory.list();
    await memory.subscribe(listed._tag === "Ok" ? listed.value.cursor : panic("not listed"), {
      changes: ({ changes }) => {
        told += changes.length;
      },
      lost: () => undefined,
    });
    for (let i = 0; i < 25; i += 1) {
      await phone.create(notePath(`n${i}.md`), encodeUtf8("新"));
    }
    await soon(() => told).toBe(25);
    await startsTold(2);
    letGo();

    await soon(() => syncs().at(-1)?.downloaded).toBe(25);
    expect(syncs().slice(1)).toMatchObject([
      { scope: "received", outcome: "needsFullSync", fullSyncReason: "manyChanges" },
      { scope: "full", outcome: "ok", fullSyncReason: "manyChanges" },
    ]);
    expect(unended(events)).toEqual([]);
  });

  test("a push whose sync state cannot be read has an end", async () => {
    const { own, state } = await breakable(await newFolder());
    const { memory, hold, startsTold, events, syncs } = await holdingTurns({ folder: own });
    const { letGo } = hold();
    await textThere(memory.asDevice("手機"), "a.md", "甲改");
    await startsTold(2);
    state.broken = true;
    letGo();
    await soon(() => syncs().length).toBeGreaterThan(2);
    expect(syncs()[1]).toMatchObject({ scope: "received", outcome: "failed" });
    expect(unended(events)).toEqual([]);
  });

  test("a push still waiting when syncing stops has an end", async () => {
    const elsewhere = open(await newFolder(), createMemoryServerVault({ files: {} }));
    const { memory, copy, hold, startsTold, events, syncs } = await holdingTurns({
      stopSync: async () => ok(elsewhere),
    });
    const { letGo } = hold();
    await textThere(memory.asDevice("手機"), "a.md", "甲改");
    await startsTold(2);
    const stopping = copy.vault.remote.stopSync?.("opened");
    letGo();
    await stopping;
    await soon(() => syncs().at(-1)?.outcome).toBe("dropped");
    expect(unended(events)).toEqual([]);
  });

  test("a sync, or what was pushed, that a defect ends is told of as crashed", async () => {
    const { memory, copy, hold, startsTold, syncs } = await holdingTurns();
    const crashes: unknown[] = [];
    // Expected here: not for Vitest, which listens to the window too.
    const onRejection = (event: PromiseRejectionEvent) => {
      if (!(event.reason instanceof RangeError)) return;
      crashes.push(event.reason);
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener("unhandledrejection", onRejection, { capture: true });
    onTestFinished(() =>
      window.removeEventListener("unhandledrejection", onRejection, { capture: true }),
    );
    const { breakLock } = hold();
    await textThere(memory.asDevice("手機"), "a.md", "甲改");
    await startsTold(2);
    copy.vault.remote.retryNow?.();
    await startsTold(3);
    breakLock();

    await soon(() => crashes.length).toBe(2);
    const ends = syncs().slice(1);
    expect(ends.map((sync) => sync.outcome)).toEqual(["crashed", "crashed"]);
    expect(ends.flatMap((sync) => sync.triggers)).toEqual(
      expect.arrayContaining(["manual", "push"]),
    );
  });

  test("a big folder read for the first time is not stalled", async () => {
    const { log, advance, of, syncs } = newLog();
    const folder = await newFolder();
    const names = Array.from({ length: 6 }, (_, i) => `${i}.md`);
    for (const name of names) await writeFile(folder, name, name);
    // oxlint-disable-next-line typescript/unbound-method -- called with the file as `this` below
    const { arrayBuffer } = File.prototype;
    const reading = vi.spyOn(File.prototype, "arrayBuffer").mockImplementation(function (
      this: File,
    ) {
      advance(10_000);
      return arrayBuffer.call(this);
    });
    onTestFinished(() => reading.mockRestore());
    open(folder, createMemoryServerVault({ files: {} }), { log });
    await soon(() => syncs()).toHaveLength(1);
    expect(syncs()).toMatchObject([{ outcome: "ok", uploaded: 6, hashCacheHits: 0 }]);
    expect(of("SyncStalled")).toEqual([]);
  });

  test("syncs with nothing to do, before the page is hidden and may not come back", async () => {
    const { log, of } = newLog();
    const events = new EventTarget();
    const { server, lists } = countingLists(createMemoryServerVault({ files: { "a.md": "甲" } }));
    const { vault } = open(await newFolder(), server, { log, events });
    await synced(vault);
    const before = lists();
    vault.remote.retryNow?.();
    await soon(lists).toBeGreaterThan(before);
    await synced(vault);
    expect(of("IdleSyncs")).toEqual([]);
    events.dispatchEvent(new Event("visibilitychange"));
    expect(of("IdleSyncs")).toMatchObject([{ triggers: ["manual"], times: 1 }]);
  });

  test("changes nothing of what the folder, its sync state and the activity log hold", async () => {
    const sessionWith = async (options: Partial<LocalCopyOptions>) => {
      const memory = createMemoryServerVault(
        { files: { "a.md": "甲", "b.md": "乙", "c.md": "丙" } },
        { now: () => 1_000 },
      );
      const folder = await newFolder();
      const { vault } = open(folder, memory, {
        ...options,
        now: () => new Date(2026, 11, 10, 9, 5),
      });
      await synced(vault);
      await save(vault, "a.md", "甲改");
      await soon(() => textOn(memory, "a.md")).toBe("甲改");
      await vault.createNote(notePath("新/d.md"), "丁");
      await soon(() => textOn(memory, "新/d.md")).toBe("丁");
      // Changed on both sides: a conflict copy.
      await textThere(memory.asDevice("手機"), "b.md", "那裡");
      await writeFile(folder, "b.md", "這裡");
      vault.remote.retryNow?.();
      await soon(async () => (await pathsOn(memory)).length).toBe(5);
      await soon(() => vault.remote.syncing()).toBe(false);
      const { state } = await keptOf(folder);
      const activity = await memory.activity();
      return {
        state,
        files: await filesOn(memory),
        here: await Promise.all((await pathsOn(memory)).map((raw) => inFolder(folder, raw))),
        activity: activity._tag === "Ok" ? activity.value : activity.error,
      };
    };
    const { log, syncs } = newLog();
    const told = await sessionWith({ log });
    expect(syncs().at(-1)).toMatchObject({ conflictCopies: 1 });
    expect(told).toEqual(await sessionWith({}));
  });
});
