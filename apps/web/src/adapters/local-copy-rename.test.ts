// Renaming and moving in a Local Copy (本機副本): the server does it, links
// rewritten, and the folder follows, over a folder in the origin private
// file system and a memory server.
import { afterEach, describe, expect, test, vi } from "vitest";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { err, ok, panic } from "@kushi/core/lib/result/index.ts";
import { decodeUtf8, encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import {
  createMemoryServerVault,
  type MemoryServerVault,
  ServerFailed,
  ServerUnreachable,
  type ServerVault,
  TooLarge,
} from "@kushi/core/sync/index.ts";
import { type LocalCopyOptions, localCopyAdapter } from "./local-copy.ts";
import type { RemoteVault } from "./remote-vault.ts";

const SCRATCH = "local-copy-rename-tests";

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

const open = (
  folder: FileSystemDirectoryHandle,
  server: ServerVault,
  options: Partial<LocalCopyOptions> = {},
) => {
  const { vault, capabilities } = localCopyAdapter({
    name: "日記本",
    vaultId: "vault-1",
    folder,
    server,
    origin: `https://${folder.name}.test`,
    offlineAccess: { read: () => "folder", write: () => undefined },
    // Nothing syncs by itself: what a rename needs sent, it sends.
    syncDelay: 60_000,
    retryEvery: 60_000,
    lookEvery: 60_000,
    events: new EventTarget(),
    ...options,
  });
  const rename = capabilities.renameWithLinks ?? panic("no renameWithLinks");
  return {
    vault,
    watch: capabilities.watch ?? panic("no watch"),
    rename: (from: string, to: string) => rename(notePath(from), notePath(to)),
    renameHolding: (from: string, to: string, hold: () => Promise<void>) =>
      rename(notePath(from), notePath(to), hold),
  };
};

/** Resolves once `vault` has synced and no sync is running. */
const synced = (vault: RemoteVault) =>
  expect.poll(() => vault.remote.lastSynced() !== undefined && !vault.remote.syncing()).toBe(true);

const openSynced = async (
  folder: FileSystemDirectoryHandle,
  server: ServerVault,
  options: Partial<LocalCopyOptions> = {},
) => {
  const copy = open(folder, server, options);
  await synced(copy.vault);
  return copy;
};

/** Every file in the folder with its text, `.kushi/local/` left out. */
const textsIn = async (folder: FileSystemDirectoryHandle): Promise<Record<string, string>> => {
  const texts: Record<string, string> = {};
  const walk = async (at: FileSystemDirectoryHandle, prefix: string) => {
    for await (const handle of at.values()) {
      const path = `${prefix}${handle.name}`;
      if (path === ".kushi/local") continue;
      if (handle.kind === "directory") await walk(handle, `${path}/`);
      else texts[path] = await (await handle.getFile()).text();
    }
  };
  await walk(folder, "");
  return texts;
};

const writeFile = async (root: FileSystemDirectoryHandle, path: string, text: string) => {
  const segments = path.split("/");
  const name = segments.pop() ?? panic("empty path");
  let folder = root;
  for (const segment of segments) {
    folder = await folder.getDirectoryHandle(segment, { create: true });
  }
  const writable = await (await folder.getFileHandle(name, { create: true })).createWritable();
  await writable.write(text);
  await writable.close();
};

const filesOn = async (server: ServerVault) => {
  const listing = await server.list();
  if (listing._tag === "Err") return panic("list failed", listing.error);
  return listing.value.entries.flatMap((entry) => (entry.kind === "file" ? [entry] : []));
};

const textsOn = async (server: ServerVault): Promise<Record<string, string>> => {
  const texts: Record<string, string> = {};
  for (const { path } of await filesOn(server)) {
    const read = await server.read(path);
    const text = read._tag === "Ok" ? decodeUtf8(read.value.content) : read;
    if (text._tag === "Ok") texts[path] = text.value;
  }
  return texts;
};

const trashOn = async (server: ServerVault) => {
  const read = await server.trash();
  return read._tag === "Ok" ? read.value.map((file) => file.path) : panic("no trash", read.error);
};

const readNote = async (vault: RemoteVault, path: string) => {
  const read = await vault.readNote(notePath(path));
  return read._tag === "Ok" ? read.value : panic(`${path} cannot be read`, read.error);
};

/** `server`, cut off or failing as `state` says while a test sets it. */
const breakable = (memory: MemoryServerVault) => {
  const state = { reachable: true };
  const guarded =
    <A extends unknown[], T>(call: (...args: A) => Promise<T>) =>
    async (...args: A) =>
      state.reachable ? call(...args) : err(new ServerUnreachable("offline"));
  const server: ServerVault = {
    ...memory,
    list: guarded(memory.list),
    read: guarded(memory.read),
    write: guarded(memory.write),
    create: guarded(memory.create),
    move: guarded(memory.move),
    changesSince: guarded(memory.changesSince),
  };
  return { state, server };
};

describe("renaming in a Local Copy", () => {
  test("is one rename with links on the server, no note modified, and the folder follows", async () => {
    let time = 1000;
    const server = createMemoryServerVault(
      { files: { "a.md": "見 [[散步]]\n", "日記/散步.md": "# 散步\n" } },
      { now: () => time },
    );
    const folder = await newFolder();
    const { vault, rename } = await openSynced(folder, server);
    time = 2000;

    expect(await rename("日記/散步.md", "日記/走路.md")).toEqual(ok({ rewritten: ["a.md"] }));

    const after = { "a.md": "見 [[走路]]\n", "日記/走路.md": "# 散步\n" };
    expect(await textsIn(folder)).toEqual(after);
    expect(await textsOn(server)).toEqual(after);
    expect((await filesOn(server)).map((file) => file.modifiedAt)).toEqual([1000, 1000]);
    const tree = await vault.listTree();
    const listed = tree._tag === "Ok" ? tree.value : panic("no tree", tree.error);
    expect(listed.find((entry) => entry.path === "a.md")).toMatchObject({ modifiedAt: 1000 });
    const activity = await server.activity();
    expect(activity._tag === "Ok" ? activity.value.entries[0]?.event : activity).toMatchObject({
      type: "moveFile",
      rewritten: ["a.md"],
    });
  });

  test("a note whose own links change keeps its history, and leaves nothing in the trash", async () => {
    const server = createMemoryServerVault({ files: { "x/a.md": "見 [[./b]]\n", "x/b.md": "乙" } });
    const folder = await newFolder();
    const { rename } = await openSynced(folder, server);
    const before = await server.history(notePath("x/a.md"));

    expect((await rename("x/a.md", "a.md"))._tag).toBe("Ok");

    const after = await server.history(notePath("a.md"));
    if (before._tag === "Err" || after._tag === "Err") return panic("no history");
    expect(after.value.map((version) => version.id)).toEqual(
      expect.arrayContaining(before.value.map((version) => version.id)),
    );
    expect(await trashOn(server)).toEqual([]);
    expect(await textsIn(folder)).toEqual(await textsOn(server));
    expect(Object.keys(await textsIn(folder))).toEqual(expect.arrayContaining(["a.md", "x/b.md"]));
    return undefined;
  });

  test("a folder moves in one step, links in and to it rewritten, with the excluded files in it", async () => {
    const server = createMemoryServerVault({
      files: {
        ".kushi/ignore": "*.tmp\n",
        "a.md": "見 [[x/b]]\n",
        "x/b.md": "見 [[../c]]\n",
        "x/深/d.md": "丁",
        "c.md": "丙",
        "封存/舊.md": "舊",
      },
    });
    const folder = await newFolder();
    await writeFile(folder, "x/深/草稿.tmp", "只在這裡");
    const { rename } = await openSynced(folder, server);

    expect((await rename("x", "封存/x"))._tag).toBe("Ok");

    const there = await textsOn(server);
    expect(Object.keys(there).toSorted()).toEqual(
      [".kushi/ignore", "a.md", "c.md", "封存/x/b.md", "封存/x/深/d.md", "封存/舊.md"].toSorted(),
    );
    expect(there["a.md"]).toContain("封存/x/b");
    expect(await textsIn(folder)).toEqual({ ...there, "封存/x/深/草稿.tmp": "只在這裡" });
    expect(await trashOn(server)).toEqual([]);
    const top: string[] = [];
    for await (const name of folder.keys()) top.push(name);
    expect(top).not.toContain("x");
  });

  test("changes not sent yet go first: none is lost, and none makes a conflict copy", async () => {
    const server = createMemoryServerVault({ files: { "a.md": "見 [[b]]\n", "b.md": "乙" } });
    const folder = await newFolder();
    const { vault, rename } = await openSynced(folder, server);
    for (const [path, text] of [
      ["a.md", "新的一行，見 [[b]]\n"],
      ["b.md", "乙，改過"],
    ] as const) {
      const { version } = await readNote(vault, path);
      expect((await vault.writeNote(notePath(path), text, version))._tag).toBe("Ok");
    }

    expect((await rename("b.md", "c.md"))._tag).toBe("Ok");

    const after = { "a.md": "新的一行，見 [[c]]\n", "c.md": "乙，改過" };
    expect(await textsOn(server)).toEqual(after);
    expect(await textsIn(folder)).toEqual(after);
  });

  test("a change another device made meanwhile is kept, its links rewritten", async () => {
    const server = createMemoryServerVault({ files: { "b.md": "乙" } });
    const folder = await newFolder();
    const { rename } = await openSynced(folder, server);
    const phone = server.asDevice("手機");
    await phone.create(notePath("新.md"), encodeUtf8("見 [[b]]\n"));
    const read = await phone.read(notePath("b.md"));
    if (read._tag === "Err") return panic("b.md is not on the server");
    await phone.write(notePath("b.md"), encodeUtf8("乙，手機改"), read.value.version);

    expect((await rename("b.md", "c.md"))._tag).toBe("Ok");

    const after = { "c.md": "乙，手機改", "新.md": "見 [[c]]\n" };
    expect(await textsOn(server)).toEqual(after);
    expect(await textsIn(folder)).toEqual(after);
    return undefined;
  });

  test("a name changed only in case is renamed too", async () => {
    const server = createMemoryServerVault({ files: { "note.md": "甲", "dir/b.md": "乙" } });
    const folder = await newFolder();
    const { rename } = await openSynced(folder, server);

    expect((await rename("note.md", "Note.md"))._tag).toBe("Ok");
    expect((await rename("dir", "Dir"))._tag).toBe("Ok");

    expect(await textsIn(folder)).toEqual({ "Note.md": "甲", "Dir/b.md": "乙" });
    expect(await textsOn(server)).toEqual({ "Note.md": "甲", "Dir/b.md": "乙" });
  });
});

describe("a note open while it is renamed, or what it links to is", () => {
  test("saving it with only its links rewritten writes nothing; with more typed, no conflict", async () => {
    let time = 1000;
    const server = createMemoryServerVault(
      { files: { "a.md": "見 [[b]]\n", "b.md": "乙" } },
      { now: () => time },
    );
    const folder = await newFolder();
    const { vault, rename } = await openSynced(folder, server);
    const { version } = await readNote(vault, "a.md");
    time = 2000;
    expect((await rename("b.md", "c.md"))._tag).toBe("Ok");

    const same = await vault.writeNote(notePath("a.md"), "見 [[c]]\n", version);
    expect(same).toMatchObject({ _tag: "Ok", value: { modifiedAt: 1000 } });
    expect(vault.remote.pending()).toBe(0);

    // Typed before the editor had the new links.
    const typed = await vault.writeNote(notePath("a.md"), "又見 [[b]]\n", version);
    expect(typed._tag).toBe("Ok");
    expect((await textsIn(folder))["a.md"]).toBe("又見 [[c]]\n");
  });

  test("a note in a folder moved twice is written where it is now, based on the version first read", async () => {
    const server = createMemoryServerVault({ files: { "x/a.md": "見 [[./b]]\n", "x/b.md": "乙" } });
    const folder = await newFolder();
    const { vault, rename } = await openSynced(folder, server);
    const { version } = await readNote(vault, "x/a.md");
    expect((await rename("x", "y"))._tag).toBe("Ok");
    expect((await rename("y/b.md", "y/c.md"))._tag).toBe("Ok");

    const written = await vault.writeNote(notePath("y/a.md"), "再見 [[./b]]\n", version);

    expect(written._tag).toBe("Ok");
    expect((await textsIn(folder))["y/a.md"]).toBe("再見 [[./c]]\n");
  });

  test("changed by another program since, both are kept as usual", async () => {
    const server = createMemoryServerVault({ files: { "a.md": "見 [[b]]\n", "b.md": "乙" } });
    const folder = await newFolder();
    const { vault, rename } = await openSynced(folder, server);
    const { version } = await readNote(vault, "a.md");
    expect((await rename("b.md", "c.md"))._tag).toBe("Ok");
    await writeFile(folder, "a.md", "在 Obsidian 改的");

    const written = await vault.writeNote(notePath("a.md"), "又見 [[c]]\n", version);

    expect(written).toMatchObject({ error: { _tag: "ChangedOutside" } });
  });

  test("a save during the rename waits for it, and goes on what it made", async () => {
    const memory = createMemoryServerVault({ files: { "a.md": "見 [[b]]\n", "b.md": "乙" } });
    const asked = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    const server: ServerVault = {
      ...memory,
      move: async (...args) => {
        asked.resolve();
        await go.promise;
        return memory.move(...args);
      },
    };
    const folder = await newFolder();
    const { vault, rename } = await openSynced(folder, server);
    const { version } = await readNote(vault, "a.md");
    const renamed = rename("b.md", "c.md");
    await asked.promise;
    const written = vault.writeNote(notePath("a.md"), "又見 [[b]]\n", version);
    const read = vault.readNote(notePath("b.md"));
    go.resolve();

    expect((await renamed)._tag).toBe("Ok");
    expect((await written)._tag).toBe("Ok");
    expect(await read).toMatchObject({ value: { text: "乙" } });
    expect(await textsIn(folder)).toEqual({ "a.md": "又見 [[c]]\n", "c.md": "乙" });
  });

  test("another device's change just before the server renamed is not written over", async () => {
    const memory = createMemoryServerVault({ files: { "a.md": "見 [[b]]\n", "b.md": "乙" } });
    const server: ServerVault = {
      ...memory,
      move: async (...args) => {
        const read = await memory.read(notePath("a.md"));
        if (read._tag === "Err") return panic("a.md is not on the server");
        await memory.write(
          notePath("a.md"),
          encodeUtf8("見 [[b]]\n手機加的\n"),
          read.value.version,
        );
        return memory.move(...args);
      },
    };
    const folder = await newFolder();
    const { vault, rename } = await openSynced(folder, server);
    const { version } = await readNote(vault, "a.md");
    expect((await rename("b.md", "c.md"))._tag).toBe("Ok");

    const written = await vault.writeNote(notePath("a.md"), "又見 [[c]]\n", version);

    expect(written).toMatchObject({ error: { _tag: "ChangedOutside" } });
    expect((await textsIn(folder))["a.md"]).toBe("見 [[c]]\n手機加的\n");
    return undefined;
  });

  test("its editor stops writing only once the sync going on is over, and what it had is sent", async () => {
    const memory = createMemoryServerVault({ files: { "a.md": "甲" } });
    const go = Promise.withResolvers<void>();
    const server: ServerVault = {
      ...memory,
      create: async (...args) => {
        await go.promise;
        return memory.create(...args);
      },
    };
    const folder = await newFolder();
    const { vault, renameHolding } = await openSynced(folder, server);
    const { version } = await readNote(vault, "a.md");
    await vault.createNote(notePath("大.md"), "很久才送完");
    vault.remote.retryNow?.();
    await expect.poll(() => vault.remote.syncing()).toBe(true);
    let held = false;
    const renamed = renameHolding("a.md", "b.md", async () => {
      held = true;
      await vault.writeNote(notePath("a.md"), "甲，改過", version);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(held).toBe(false);
    go.resolve();

    expect((await renamed)._tag).toBe("Ok");
    expect(held).toBe(true);
    expect((await textsOn(memory))["b.md"]).toBe("甲，改過");
  });
});

describe("a rename that cannot be made leaves the folder and the server as they were", () => {
  const files = { "a.md": "見 [[b]]\n", "b.md": "乙" };

  test("the server out of reach", async () => {
    const memory = createMemoryServerVault({ files });
    const { state, server } = breakable(memory);
    const folder = await newFolder();
    const { vault, rename } = await openSynced(folder, server);
    state.reachable = false;

    expect(await rename("b.md", "c.md")).toMatchObject({ error: { _tag: "VaultAccessFailed" } });

    expect(vault.remote.online()).toBe(false);
    expect(await textsIn(folder)).toEqual(files);
    expect(await textsOn(memory)).toEqual(files);
  });

  test.each([
    ["the server failing on what is renamed", "b.md", new ServerFailed(500)],
    ["the server failing on a note that links to it", "a.md", new ServerFailed(500)],
    ["what is renamed too large for the server", "b.md", new TooLarge(notePath("b.md"), 1)],
  ])("%s", async (_, failing, failure) => {
    const memory = createMemoryServerVault({ files });
    const server: ServerVault = {
      ...memory,
      write: async (path, ...rest) =>
        path === failing ? err(failure) : memory.write(path, ...rest),
    };
    const folder = await newFolder();
    const { vault, rename } = await openSynced(folder, server);
    const { text, version } = await readNote(vault, failing);
    await vault.writeNote(notePath(failing), `${text}改`, version);

    expect(await rename("b.md", "c.md")).toMatchObject({ error: { _tag: "VaultAccessFailed" } });

    expect(await textsIn(folder)).toEqual({ ...files, [failing]: `${text}改` });
    expect(await textsOn(memory)).toEqual(files);
  });

  test("the first sync not done", async () => {
    const memory = createMemoryServerVault({ files });
    const go = Promise.withResolvers<void>();
    const server: ServerVault = {
      ...memory,
      read: async (path) => {
        await go.promise;
        return memory.read(path);
      },
    };
    const folder = await newFolder();
    const { vault, rename } = open(folder, server);
    await expect.poll(() => vault.remote.download?.()).toBeDefined();
    expect(vault.remote.firstSyncDone?.()).toBe(false);

    const renamed = rename("b.md", "c.md");
    expect(await renamed).toMatchObject({ error: { _tag: "VaultAccessFailed" } });

    go.resolve();
    await synced(vault);
    expect(vault.remote.firstSyncDone?.()).toBe(true);
    expect(await textsOn(memory)).toEqual(files);
  });

  test("a name this computer cannot hold", async () => {
    const memory = createMemoryServerVault({ files });
    const folder = await newFolder();
    const { rename } = await openSynced(folder, memory);
    // As Chrome refuses a name the system does not allow, outside the origin private file system.
    // oxlint-disable-next-line typescript/unbound-method -- called below on the handle it is asked of
    const { getFileHandle } = FileSystemDirectoryHandle.prototype;
    const spy = vi
      .spyOn(FileSystemDirectoryHandle.prototype, "getFileHandle")
      .mockImplementation(async function (this: FileSystemDirectoryHandle, name, options) {
        return name.includes("?") && options?.create === true
          ? Promise.reject(new TypeError("Name is not allowed."))
          : getFileHandle.call(this, name, options);
      });

    const renamed = await rename("b.md", "真的?.md");
    spy.mockRestore();

    expect(renamed).toMatchObject({ error: { _tag: "VaultAccessFailed" } });
    expect(await textsIn(folder)).toEqual(files);
    expect(await textsOn(memory)).toEqual(files);
  });

  test("something only the folder has is at the new name", async () => {
    const server = createMemoryServerVault({ files: { ...files, ".kushi/ignore": "c.md\n" } });
    const folder = await newFolder();
    await writeFile(folder, "c.md", "只在這裡");
    const { rename } = await openSynced(folder, server);

    expect(await rename("b.md", "c.md")).toMatchObject({ error: { _tag: "AlreadyExists" } });
    // Nor can what only the folder has be renamed by the server.
    expect(await rename("c.md", "d.md")).toMatchObject({ error: { _tag: "VaultAccessFailed" } });

    expect(await textsIn(folder)).toMatchObject({ ...files, "c.md": "只在這裡" });
    expect(await textsOn(server)).toMatchObject(files);
  });
});

test("the connection lost right after the server renamed, the folder has it all the same", async () => {
  const memory = createMemoryServerVault({ files: { "a.md": "見 [[b]]\n", "b.md": "乙" } });
  const { state, server } = breakable(memory);
  const folder = await newFolder();
  const { vault, rename } = await openSynced(folder, {
    ...server,
    move: async (...args) => {
      const moved = await memory.move(...args);
      state.reachable = false;
      return moved;
    },
  });

  expect((await rename("b.md", "c.md"))._tag).toBe("Ok");

  const after = { "a.md": "見 [[c]]\n", "c.md": "乙" };
  expect(vault.remote.online()).toBe(false);
  expect(await textsIn(folder)).toEqual(after);
  state.reachable = true;
  vault.remote.retryNow?.();
  await expect.poll(() => vault.remote.online()).toBe(true);
  expect(await textsIn(folder)).toEqual(after);
  expect(await textsOn(memory)).toEqual(after);
});
