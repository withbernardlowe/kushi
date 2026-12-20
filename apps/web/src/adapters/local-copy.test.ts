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
