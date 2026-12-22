// The Local Copy (本機副本) adapter on its own, over a folder in the origin
// private file system and a memory server: what it keeps in the folder's
// `.kushi/local/` across a reload.
import { afterEach, describe, expect, test } from "vitest";
import { err, panic } from "@kushi/core/lib/result/index.ts";
import {
  createMemoryServerVault,
  ServerUnreachable,
  type ServerVault,
} from "@kushi/core/sync/index.ts";
import type { ReportEvent } from "@kushi/core/sync/protocol.ts";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import type { Vault, VaultEntry, VaultFile } from "@kushi/core/core/vault/index.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import type { RemoteVault } from "./remote-vault.ts";
import { localCopyAdapter } from "./local-copy.ts";
import { readSyncState } from "./local-copy-folder.ts";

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

/** The file at `raw` in `vault`'s list. */
const listedFile = async (vault: Vault, raw: string): Promise<VaultFile | undefined> => {
  const tree = await vault.listTree();
  if (tree._tag === "Err") return panic("the vault cannot be listed", tree.error);
  const filesIn = (entries: readonly VaultEntry[]): VaultFile[] =>
    entries.flatMap((entry) => (entry.kind === "file" ? [entry] : filesIn(entry.children)));
  return filesIn(tree.value).find((entry) => entry.path === raw);
};
const timeOf = async (vault: Vault, raw: string) => (await listedFile(vault, raw))?.modifiedAt;

const writeInFolder = async (folder: FileSystemDirectoryHandle, name: string, text: string) => {
  const writable = await (await folder.getFileHandle(name, { create: true })).createWritable();
  await writable.write(text);
  await writable.close();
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
  const synced = (vault: RemoteVault) =>
    expect
      .poll(() => vault.remote.lastSynced() !== undefined && !vault.remote.syncing())
      .toBe(true);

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
    await writeInFolder(folder, "c.md", "在 Obsidian 改的");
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
