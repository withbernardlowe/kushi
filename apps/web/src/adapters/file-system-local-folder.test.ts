import { afterEach, expect, test, vi } from "vitest";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { fromPromise, panic } from "@kushi/core/lib/result/index.ts";
import { decodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { LOCAL_HASH_CACHE_PATH, parseHashCache } from "@kushi/core/sync/hash-cache.ts";
import {
  describeHashCacheContract,
  describeLocalFolderContract,
  type LocalFolderSeed,
} from "@kushi/core/sync/local-folder-contract.ts";
import { createMemoryServerVault } from "@kushi/core/sync/memory-server.ts";
import { EMPTY_MIRROR_BASE, type MirrorBase, syncMirror } from "@kushi/core/sync/mirror.ts";
import type { ServerVault } from "@kushi/core/sync/protocol.ts";
import { edited, TASKS, tasksIn } from "@kushi/core/sync/tasks-file-testing.ts";
import { openFileSystemLocalFolder } from "./file-system-local-folder.ts";
import { fileSystemVault } from "./file-system-vault.ts";
import { sha256Hex } from "./sha256.ts";

// The origin private file system gives real FileSystemDirectoryHandles in
// Chromium and Firefox alike, with no directory picker to click through.
const SCRATCH = "local-folder-tests";
const scratch = async (): Promise<FileSystemDirectoryHandle> =>
  (await navigator.storage.getDirectory()).getDirectoryHandle(SCRATCH, { create: true });

afterEach(async () => {
  vi.restoreAllMocks();
  await (await navigator.storage.getDirectory()).removeEntry(SCRATCH, { recursive: true });
});

const folderAt = async (
  root: FileSystemDirectoryHandle,
  segments: readonly string[],
): Promise<FileSystemDirectoryHandle> => {
  let folder = root;
  for (const segment of segments) {
    folder = await folder.getDirectoryHandle(segment, { create: true });
  }
  return folder;
};

const writeText = async (root: FileSystemDirectoryHandle, path: string, text: string) => {
  const segments = path.split("/");
  const name = segments.pop() ?? panic("empty path");
  const folder = await folderAt(root, segments);
  const writable = await (await folder.getFileHandle(name, { create: true })).createWritable();
  await writable.write(text);
  await writable.close();
};

/** Every file under `folder` outside `.kushi/local`, as text, by its name as stored. */
const filesUnder = async (
  folder: FileSystemDirectoryHandle,
  prefix = "",
): Promise<Record<string, string>> => {
  const found: Record<string, string> = {};
  for await (const handle of folder.values()) {
    const path = `${prefix}${handle.name}`;
    if (path === ".kushi/local") continue;
    if (handle.kind === "directory") Object.assign(found, await filesUnder(handle, `${path}/`));
    else found[path] = await (await handle.getFile()).text();
  }
  return found;
};

const seeded = async (files: Readonly<Record<string, string>>, folders: readonly string[] = []) => {
  const root = await (await scratch()).getDirectoryHandle("vault", { create: true });
  for (const [path, text] of Object.entries(files)) await writeText(root, path, text);
  for (const folder of folders) await folderAt(root, folder.split("/"));
  return root;
};

const opened = async (root: FileSystemDirectoryHandle) => {
  const folder = await openFileSystemLocalFolder(root);
  return folder._tag === "Ok" ? folder.value : panic("cannot open the folder", folder.error);
};

/** The text at `path` under `root`; undefined when there is none. */
const peek = async (root: FileSystemDirectoryHandle, path: string) => {
  const segments = path.split("/");
  const name = segments.pop() ?? panic("empty path");
  return fromPromise(
    async () => {
      let folder = root;
      for (const segment of segments) folder = await folder.getDirectoryHandle(segment);
      return (await (await folder.getFileHandle(name)).getFile()).text();
    },
    () => undefined,
  ).then((read) => (read._tag === "Ok" ? read.value : undefined));
};

const openSeeded = async (seed: LocalFolderSeed) => {
  const root = await seeded(seed.files, seed.folders);
  return {
    folder: await opened(root),
    stored: () => filesUnder(root),
    put: (path: string, text: string) => writeText(root, path, text),
    peek: (path: string) => peek(root, path),
  };
};

describeLocalFolderContract(openSeeded);
describeHashCacheContract(openSeeded);

test("the origin private file system tells names apart by case", async () => {
  expect((await opened(await seeded({}))).caseSensitive).toBe(true);
});

test("a new file leaves no temporary file behind in .kushi/local", async () => {
  const root = await seeded({});
  const folder = await opened(root);
  await folder.write(notePath("a.md"), new TextEncoder().encode("a"), undefined);
  const temp = await (await root.getDirectoryHandle(".kushi")).getDirectoryHandle("local");
  expect(await filesUnder(await temp.getDirectoryHandle("tmp"))).toEqual({});
});

/** Runs `before` ahead of every `getFile()`, with the file's name and how often it was asked for. */
const beforeGetFile = (before: (name: string, call: number) => Promise<void>) => {
  // oxlint-disable-next-line typescript/unbound-method -- called with the handle as `this` below
  const { getFile } = FileSystemFileHandle.prototype;
  const calls = new Map<string, number>();
  vi.spyOn(FileSystemFileHandle.prototype, "getFile").mockImplementation(async function (
    this: FileSystemFileHandle,
  ) {
    const call = (calls.get(this.name) ?? 0) + 1;
    calls.set(this.name, call);
    await before(this.name, call);
    return getFile.call(this);
  });
};

const listingOf = async (root: FileSystemDirectoryHandle) => {
  const entries = await (await opened(root)).list();
  return entries._tag === "Ok" ? entries.value : panic("list failed", entries.error);
};

test("listing asks for many files at once, but never more than 32, and lists them all", async () => {
  const files = Object.fromEntries(
    Array.from({ length: 80 }, (_, i) => [`f${i % 4}/note-${i}.md`, `text ${i}`]),
  );
  const root = await seeded(files);
  let running = 0;
  let most = 0;
  beforeGetFile(async () => {
    running += 1;
    most = Math.max(most, running);
    // Held for a moment, so that every call allowed to overlap does.
    await new Promise((resolve) => setTimeout(resolve, 5));
    running -= 1;
  });

  const first = await listingOf(root);
  expect(most).toBeGreaterThan(1);
  expect(most).toBeLessThanOrEqual(32);

  const hashes = Object.fromEntries(
    await Promise.all(
      Object.entries(files).map(async ([path, text]): Promise<[string, string]> => [
        path,
        await sha256Hex(new TextEncoder().encode(text)),
      ]),
    ),
  );
  expect(
    Object.fromEntries(first.flatMap((e) => (e.kind === "file" ? [[e.path, e.hash]] : []))),
  ).toEqual(hashes);
  expect(first.flatMap((e) => (e.kind === "folder" ? [e.path] : [])).toSorted()).toEqual([
    ".kushi",
    "f0",
    "f1",
    "f2",
    "f3",
  ]);
  // From the cache: the same entries in the same order.
  expect(await listingOf(root)).toEqual(first);
});

test.for([
  ["looked at", 1],
  ["read", 2],
] as const)(
  "a file that goes away before it is %s is not listed, nor kept in the hash cache",
  async ([, goneAt]) => {
    const root = await seeded({ "a.md": "a", "gone.md": "gone", "z.md": "z" });
    beforeGetFile(async (name, call) => {
      if (name === "gone.md" && call === goneAt) await root.removeEntry(name);
    });
    const files = (await listingOf(root)).filter((e) => e.kind === "file");
    expect(files.map((e) => e.path).toSorted()).toEqual(["a.md", "z.md"]);
    const cache = parseHashCache(await peek(root, LOCAL_HASH_CACHE_PATH));
    expect([...cache.keys()]).toEqual(["a.md", "z.md"]);
  },
);

test.for([
  ["looked at", 1],
  ["read", 2],
] as const)(
  "a file that cannot be %s fails the listing, and the hash cache is not written",
  async ([, failsAt]) => {
    const root = await seeded({ "a.md": "a", "日記/bad.md": "bad", "z.md": "z" });
    beforeGetFile(async (name, call) => {
      if (name === "bad.md" && call === failsAt) {
        await Promise.reject(new DOMException("denied", "NotAllowedError"));
      }
    });
    expect(await (await opened(root)).list()).toMatchObject({
      _tag: "Err",
      error: { _tag: "LocalFolderFailed", path: "日記/bad.md" },
    });
    expect(await peek(root, LOCAL_HASH_CACHE_PATH)).toBeUndefined();
  },
);

/** Every file on `server`, as text, by path. */
const serverFiles = async (server: ServerVault): Promise<Record<string, string>> => {
  const listing = await server.list();
  if (listing._tag === "Err") return panic("list failed", listing.error);
  const files: Record<string, string> = {};
  for (const entry of listing.value.entries) {
    if (entry.kind !== "file") continue;
    const read = await server.read(entry.path);
    if (read._tag === "Err") return panic("read failed", read.error);
    const text = decodeUtf8(read.value.content);
    files[entry.path] = text._tag === "Ok" ? text.value : panic("not UTF-8");
  }
  return files;
};

test("the mirror syncs a folder in the browser with a vault on a server, both ways", async () => {
  const server = createMemoryServerVault({
    files: { "日記/2026-12-10.md": "散步", "img/a.png": "png bytes" },
  });
  const root = await seeded({ "只在這台.md": "local" });
  const local = await opened(root);
  const sync = async (base: MirrorBase) => {
    const synced = await syncMirror({ local, remote: server, base, now: () => new Date() });
    return synced._tag === "Ok" ? synced.value.base : panic("sync failed", synced.error);
  };

  const base = await sync(EMPTY_MIRROR_BASE);
  const both = { "日記/2026-12-10.md": "散步", "img/a.png": "png bytes", "只在這台.md": "local" };
  expect(await filesUnder(root)).toEqual(both);
  expect(await serverFiles(server)).toEqual(both);

  // Obsidian edits a note; another device deletes the picture.
  await writeText(root, "日記/2026-12-10.md", "散步，然後下雨");
  const listed = await server.list();
  const png =
    listed._tag === "Ok" ? listed.value.entries.find((e) => e.path === "img/a.png") : undefined;
  const version = png?.kind === "file" ? png.version : panic("no picture on the server");
  await server.deleteFile(notePath("img/a.png"), version);

  await sync(base);
  const after = { "日記/2026-12-10.md": "散步，然後下雨", "只在這台.md": "local" };
  expect(await filesUnder(root)).toEqual(after);
  expect(await serverFiles(server)).toEqual(after);
});

test("a full sync while another tab is making the tasks file waits for its text, and leaves no conflict copy", async () => {
  const task = (title: string) =>
    edited(undefined, { task: title, changeId: `made-${title}`, set: { title }, minute: 0 });
  const server = createMemoryServerVault({ files: { [TASKS]: task("訂旅館") } });
  const root = await seeded({});
  const local = await opened(root);
  const { promise: released, resolve: letWrite } = Promise.withResolvers<void>();
  const { promise: making, resolve: begun } = Promise.withResolvers<void>();
  // oxlint-disable-next-line typescript/unbound-method -- called with the handle as `this` below
  const { createWritable } = FileSystemFileHandle.prototype;
  const spy = vi
    .spyOn(FileSystemFileHandle.prototype, "createWritable")
    .mockImplementation(async function (this: FileSystemFileHandle) {
      if (this.name === "tasks.json") {
        spy.mockRestore();
        begun();
        await released;
      }
      return createWritable.call(this);
    });
  // The file is there by then, with nothing in it yet.
  const made = fileSystemVault(root).createNote(TASKS, task("買票"));
  await making;

  const synced = await syncMirror({
    local: {
      ...local,
      read: async (path) => {
        const read = local.read(path);
        if (path === TASKS) letWrite();
        return read;
      },
    },
    remote: server,
    base: EMPTY_MIRROR_BASE,
    now: () => new Date(),
  });
  expect(synced).toMatchObject({ _tag: "Ok", value: { conflictCopies: [] } });
  expect((await made)._tag).toBe("Ok");

  const files = await filesUnder(root);
  expect(Object.keys(files)).toEqual([TASKS]);
  expect(tasksIn(files[TASKS])).toEqual(["訂旅館", "買票"]);
  expect(await serverFiles(server)).toEqual(files);
});

test("a listing tells how it gets on with each file it reads", async () => {
  const folder = await opened(await seeded({ "a.md": "a", "b/c.md": "c", "d.md": "d" }));
  // oxlint-disable-next-line typescript/unbound-method -- called with the file as `this` below
  const { arrayBuffer } = File.prototype;
  const seen: (number | undefined)[] = [];
  vi.spyOn(File.prototype, "arrayBuffer").mockImplementation(function (this: File) {
    seen.push(folder.listingProgress?.());
    return arrayBuffer.call(this);
  });
  await folder.list();
  seen.push(folder.listingProgress?.());
  expect(seen).toHaveLength(4);
  expect(new Set(seen).size).toBe(4);
  expect(seen).toEqual(seen.toSorted((one = 0, other = 0) => one - other));
});

test("a listing given up half way is no listing: the hash cache and the names' spelling stay", async () => {
  // Stored in NFD, as macOS may store it.
  const nfd = "caf\u00e9.md".normalize("NFD");
  const root = await seeded({ "a.md": "a", [nfd]: "old", "z.md": "z" });
  const folder = await opened(root);
  await folder.list();
  const cache = await peek(root, ".kushi/local/hashes.json");
  await writeText(root, "a.md", "changed");

  const giveUp = new AbortController();
  // oxlint-disable-next-line typescript/unbound-method -- called with the handle as `this` below
  const { getFile } = FileSystemFileHandle.prototype;
  const spy = vi.spyOn(FileSystemFileHandle.prototype, "getFile").mockImplementation(function (
    this: FileSystemFileHandle,
  ) {
    if (this.name.endsWith(".md")) giveUp.abort();
    return getFile.call(this);
  });
  const listed = await folder.list(giveUp.signal);
  spy.mockRestore();

  expect(giveUp.signal.aborted).toBe(true);
  expect(listed._tag).toBe("Err");
  expect(await peek(root, ".kushi/local/hashes.json")).toEqual(cache);
  const path = notePath("caf\u00e9.md");
  const written = await folder.write(
    path,
    new TextEncoder().encode("new"),
    await sha256Hex(new TextEncoder().encode("old")),
  );
  expect(written._tag).toBe("Ok");
  expect(await filesUnder(root)).toEqual({ "a.md": "changed", [nfd]: "new", "z.md": "z" });
});
