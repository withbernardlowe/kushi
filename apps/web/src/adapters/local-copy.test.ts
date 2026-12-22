// The Local Copy (本機副本) adapter on its own, over a folder in the origin
// private file system and a memory server: what it keeps in the folder's
// `.kushi/local/` across a reload.
import { afterEach, describe, expect, test } from "vitest";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { err, ok, panic } from "@kushi/core/lib/result/index.ts";
import {
  createMemoryServerVault,
  LocalFolderFailed,
  ServerUnreachable,
  type ServerVault,
} from "@kushi/core/sync/index.ts";
import type { ReportEvent } from "@kushi/core/sync/protocol.ts";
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

/** A Local Copy of the vault on `server` in `folder`, as the app opens one; one sync at a time. */
const open = (folder: FileSystemDirectoryHandle, server: ServerVault) => {
  let queue = Promise.resolve();
  return localCopyAdapter({
    name: "日記本",
    vaultId: "vault-1",
    folder,
    server,
    origin: "https://kushi.test",
    offlineAccess: { read: () => "folder", write: () => undefined },
    syncDelay: 0,
    retryEvery: 60_000,
    lookEvery: 60_000,
    events: new EventTarget(),
    exclusively: <T>(run: () => Promise<T>): Promise<T> => {
      const ran = queue.then(run);
      queue = ran.then(
        () => undefined,
        () => undefined,
      );
      return ran;
    },
  });
};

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
