// The Local Copy (本機副本) adapter on its own, over a folder in the origin
// private file system and a memory server: what it keeps in the folder's
// `.kushi/local/` across a reload.
import { afterEach, describe, expect, test } from "vitest";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { err, ok, panic } from "@kushi/core/lib/result/index.ts";
import {
  type Changes,
  createMemoryServerVault,
  LocalFolderFailed,
  ServerUnreachable,
  type ServerVault,
} from "@kushi/core/sync/index.ts";
import type { ReportEvent } from "@kushi/core/sync/protocol.ts";
import { decodeUtf8, encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import {
  moveToTrash,
  type Vault,
  type VaultEntry,
  type VaultFile,
} from "@kushi/core/core/vault/index.ts";
import type { RemoteVault } from "./remote-vault.ts";
import { fileSystemVault } from "./file-system-vault.ts";
import { localCopyAdapter } from "./local-copy.ts";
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
const open = (folder: FileSystemDirectoryHandle, server: ServerVault) =>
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
  const copy = localCopyAdapter({
    name: "日記本",
    vaultId: "vault-1",
    folder,
    server,
    origin: "https://kushi.test",
    offlineAccess: { read: () => "folder", write: () => undefined },
    syncDelay: 0,
    retryEvery: 60_000,
    lookEvery: 60_000,
    events,
    exclusively,
    stopSync,
  });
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

/** Resolves once `vault` has synced and no sync is running. */
const synced = (vault: RemoteVault) =>
  expect.poll(() => vault.remote.lastSynced() !== undefined && !vault.remote.syncing()).toBe(true);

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
  /** What is at `raw` in `folder`, as text; undefined when nothing is. */
  const textIn = async (folder: FileSystemDirectoryHandle, raw: string) => {
    const read = await fileSystemVault(folder).readNote(notePath(raw));
    return read._tag === "Ok" ? read.value.text : undefined;
  };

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

    expect(await textIn(folder, ".trash/工作/b.md")).toBe("乙");
    expect(await trashOn(memory)).toEqual(["工作/b.md"]);
    release();
    await synced(vault);
    expect(await textIn(folder, "a.md")).toBe("甲");
    expect(await textIn(folder, "工作/b.md")).toBeUndefined();
    expect(await onServer(memory)).not.toContain("工作");
  });

  test("a file down already, the download then cut short, does not come back either", async () => {
    const { memory, server, cut } = holding({ "a.md": "甲", "b.md": "乙" }, "b.md");
    const folder = await newFolder();
    const { vault } = open(folder, server);
    await expect.poll(() => textIn(folder, "a.md")).toBe("甲");
    cut();
    await expect.poll(() => vault.remote.syncing()).toBe(false);

    expect((await moveToTrash(vault, notePath("a.md")))._tag).toBe("Ok");

    await synced(vault);
    expect(await textIn(folder, "a.md")).toBeUndefined();
    expect(await textIn(folder, ".trash/a.md")).toBe("甲");
    expect(await trashOn(memory)).toEqual(["a.md"]);
  });

  test("with the server out of reach, neither is deleted, and it says so", async () => {
    const { memory, server, state, cut } = holding({ "a.md": "甲", "b.md": "乙" }, "b.md");
    const folder = await newFolder();
    const { vault } = open(folder, server);
    await expect.poll(() => textIn(folder, "a.md")).toBe("甲");
    state.reachable = false;
    cut();
    await expect.poll(() => vault.remote.syncing()).toBe(false);

    for (const raw of ["a.md", "b.md"]) {
      expect(await moveToTrash(vault, notePath(raw))).toMatchObject({
        error: { _tag: "VaultAccessFailed" },
      });
    }

    expect(await textIn(folder, "a.md")).toBe("甲");
    expect(await textIn(folder, ".trash/a.md")).toBeUndefined();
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

describe("changes the folder has already (認出已經同步過的變更)", () => {
  /**
   * A server that counts the times it is listed, twice in a full sync, and
   * whose pushes wait from `hold` on until `release` gives them all as one
   * batch or `releaseEach` one by one.
   */
  const pushingServer = (files: Record<string, string>) => {
    const memory = createMemoryServerVault({ files });
    let lists = 0;
    let pushed = 0;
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
        const give = (changes: Changes) => {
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
  };

  /** A watched Local Copy in `folder`, synced, with the paths its screen is told of. */
  const openTab = async (folder: FileSystemDirectoryHandle, server: ServerVault): Promise<Tab> => {
    const events = new EventTarget();
    const copy = localCopyAdapter({
      name: "日記本",
      vaultId: "vault-1",
      folder,
      server,
      origin: `https://${folder.name}.test`,
      offlineAccess: { read: () => "folder", write: () => undefined },
      syncDelay: 0,
      retryEvery: 60_000,
      lookEvery: 60_000,
      events,
    });
    const told: string[] = [];
    copy.capabilities.watch?.((path) => told.push(path));
    await synced(copy.vault);
    const tab = {
      vault: copy.vault,
      told,
      /** Looks at the folder, as on coming back to Kushi. */
      look: () => events.dispatchEvent(new Event("focus")),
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

  const save = async ({ vault }: Tab, raw: string, text: string) => {
    const read = await vault.readNote(notePath(raw));
    if (read._tag === "Err") return panic(`${raw} cannot be read`, read.error);
    const written = await vault.writeNote(notePath(raw), text, read.value.version);
    return written._tag === "Ok" ? undefined : panic(`${raw} cannot be saved`, written.error);
  };

  const inFolder = async (folder: FileSystemDirectoryHandle, raw: string) => {
    const read = await fileSystemVault(folder).readNote(notePath(raw));
    return read._tag === "Ok" ? read.value.text : read.error._tag;
  };

  const onServer = async (server: ServerVault, raw: string) => {
    const read = await server.read(notePath(raw));
    return read._tag === "Ok" ? decodeUtf8(read.value.content) : read.error;
  };

  /** Writes `raw` on the server as another device. */
  const writeElsewhere = async (server: ServerVault, raw: string, text: string) => {
    const read = await server.read(notePath(raw));
    if (read._tag === "Err") return panic(`${raw} is not on the server`, read.error);
    return server.write(notePath(raw), encodeUtf8(text), read.value.version);
  };

  test("a note saved is synced in full once, its push coming back included", async () => {
    const { memory, server, fullSyncs, pushed } = pushingServer({ "a.md": "甲" });
    const folder = await newFolder();
    const tab = await openTab(folder, server);
    const before = fullSyncs();

    await save(tab, "a.md", "甲改");
    await expect.poll(pushed).toBe(1);
    await idle(folder, tab);

    expect(fullSyncs() - before).toBe(1);
    expect(await onServer(memory, "a.md")).toEqual(ok("甲改"));
    // Its own change is no news to the screen.
    expect(tab.told).toEqual([]);
  });

  test("a note made in a new folder, then deleted, is synced in full once each", async () => {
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
    expect(fullSyncs() - before).toBe(2);
    expect(await onServer(memory, "工作/b.md")).toMatchObject({ _tag: "FileNotFound" });
  });

  test("saved twice, the first version's push coming late neither syncs nor brings it back", async () => {
    const { memory, server, fullSyncs, hold, heldBack, releaseEach } = pushingServer({
      "a.md": "甲",
    });
    const folder = await newFolder();
    const tab = await openTab(folder, server);
    hold();
    await save(tab, "a.md", "第一版");
    await expect.poll(heldBack).toBe(1);
    await idle(folder, tab);
    await save(tab, "a.md", "第二版");
    await expect.poll(heldBack).toBe(2);
    await idle(folder, tab);
    const before = fullSyncs();

    releaseEach();
    await idle(folder, tab);

    expect(fullSyncs() - before).toBe(0);
    expect(await inFolder(folder, "a.md")).toBe("第二版");
    expect(await onServer(memory, "a.md")).toEqual(ok("第二版"));
  });

  test("another device's change pushed in one batch with this one's comes into the folder", async () => {
    const { memory, server, hold, heldBack, release } = pushingServer({
      "a.md": "甲",
      "b.md": "乙",
    });
    const folder = await newFolder();
    const tab = await openTab(folder, server);
    hold();
    await save(tab, "a.md", "甲改");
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

  test("saved in one tab, another does not sync in full, but shows it", async () => {
    const { server, fullSyncs, pushed } = pushingServer({ "a.md": "甲" });
    const folder = await newFolder();
    const tab = await openTab(folder, server);
    const other = await openTab(folder, server);
    await idle(folder, tab, other);
    const before = fullSyncs();

    await save(tab, "a.md", "甲改");
    // Told to both tabs.
    await expect.poll(pushed).toBe(2);
    await idle(folder, tab, other);

    expect(fullSyncs() - before).toBe(1);
    expect(other.told).toEqual(["a.md"]);
    expect(tab.told).toEqual([]);
  });

  test("a save in another tab that this one's own sync comes upon first is shown all the same", async () => {
    const { server, hold, heldBack } = pushingServer({ "a.md": "甲", "b.md": "乙" });
    const folder = await newFolder();
    const tab = await openTab(folder, server);
    const other = await openTab(folder, server);
    await idle(folder, tab, other);
    hold();
    await save(tab, "a.md", "甲改");
    await expect.poll(heldBack).toBe(2);
    await idle(folder, tab, other);

    await save(other, "b.md", "乙改");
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
    await save(tab, "a.md", "甲改");
    await expect.poll(pushed).toBe(2);
    await idle(folder, tab, other);

    other.look();
    await idle(folder, tab, other);
    expect(fullSyncs() - before).toBe(1);

    await writeFile(folder, "b.md", "在 Obsidian 改的");
    other.look();
    await expect.poll(() => onServer(memory, "b.md")).toEqual(ok("在 Obsidian 改的"));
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
    await save(tab, "a.md", "甲改");
    await expect.poll(heldBack).toBe(2);
    await idle(folder, tab, other);
    await writeFile(folder, "b.md", "在 Obsidian 改的");
    releaseEach();
    await idle(folder, tab, other);

    other.look();

    await expect.poll(() => onServer(memory, "b.md")).toEqual(ok("在 Obsidian 改的"));
  });

  test("a file another program changes while a sync brings another down is found by the next look", async () => {
    const { memory, server } = pushingServer({ "a.md": "甲", "b.md": "乙" });
    const folder = await newFolder();
    const outside = { due: false, syncing: () => false };
    const tab = await openTab(folder, {
      ...server,
      // Read while syncing, the file is coming down: the sync has listed the folder already.
      read: async (path) => {
        if (outside.due && outside.syncing()) {
          outside.due = false;
          await writeFile(folder, "b.md", "在 Obsidian 改的");
        }
        return server.read(path);
      },
    });
    await idle(folder, tab);
    outside.syncing = tab.vault.remote.syncing;
    outside.due = true;
    await writeElsewhere(memory.asDevice("手機"), "a.md", "手機改的");
    await expect.poll(() => inFolder(folder, "a.md")).toBe("手機改的");
    await idle(folder, tab);

    tab.look();

    await expect.poll(() => onServer(memory, "b.md")).toEqual(ok("在 Obsidian 改的"));
  });
});
