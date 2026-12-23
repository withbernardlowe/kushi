// The local side of the mirror (鏡像) in the browser: a folder on this
// computer, picked through File System Access, that holds every file of a
// remote vault (the Local Copy, 本機副本). How it treats the folder:
//
// - Another program (Obsidian, git) may have the folder open, so no write
//   leaves half a file. A new file is written in `.kushi/local/tmp` and moved
//   into place; a file already there is replaced through `createWritable`,
//   which writes to a swap file and swaps it in only when closed. The browser
//   offers no rename onto an existing file, and this is the equivalent.
// - Paths are compared in NFC; a name stored in NFD (as macOS may store it)
//   keeps its own spelling on disk.
// - `.kushi/local/`, the device's own state, is never listed.
import {
  FileNotFound,
  FolderNotEmpty,
  type NotePath,
  parseNotePath,
} from "@kushi/core/core/vault/index.ts";
import {
  type AsyncResult,
  err,
  fromPromise,
  ok,
  type Result,
} from "@kushi/core/lib/result/index.ts";
import { LOCAL_STATE_FOLDER } from "@kushi/core/sync/excluded-paths.ts";
import {
  cachedHash,
  cacheTime,
  type HashCache,
  type HashCacheEntry,
  hashCacheText,
  LOCAL_HASH_CACHE_PATH,
  parseHashCache,
  sameHashCache,
} from "@kushi/core/sync/hash-cache.ts";
import {
  CannotHoldName,
  type FolderListing,
  type LocalEntry,
  type LocalFolder,
  LocalChanged,
  LocalFolderFailed,
} from "@kushi/core/sync/local-folder.ts";
import type { ContentHash } from "@kushi/core/sync/protocol.ts";
import { inTurn } from "./file-system-vault.ts";
import { sha256Hex } from "./sha256.ts";

/** Where temporary files wait before they are moved into place. */
const TEMP_FOLDER = `${LOCAL_STATE_FOLDER}/tmp`;

/** How many files a listing asks the browser about at the same time. */
const LIST_CONCURRENCY = 32;

/** What `currentHash` gives for a folder: a value no hash can be. */
const FOLDER_HASH = "(a folder)";

/** What File System Access throws when a path is missing or names the wrong kind of entry. */
const isMissing = (cause: unknown): boolean =>
  cause instanceof DOMException &&
  (cause.name === "NotFoundError" || cause.name === "TypeMismatchError");

/** What File System Access throws for a name it will not create (`..`, a name the OS refuses). */
const isBadName = (cause: unknown): boolean => cause instanceof TypeError;

const failed = (path: string) => (cause: unknown) => new LocalFolderFailed(path, cause);

/** A file or folder handle found at a path. */
type Found =
  | { readonly kind: "file"; readonly handle: FileSystemFileHandle }
  | { readonly kind: "folder"; readonly handle: FileSystemDirectoryHandle };

/** Chromium can move folders too; the standard moves files only. */
type MovableFolder = FileSystemDirectoryHandle & {
  readonly move?: (folder: FileSystemDirectoryHandle, name: string) => Promise<void>;
};

const bytesOf = async (handle: FileSystemFileHandle): Promise<Uint8Array<ArrayBuffer>> =>
  new Uint8Array(await (await handle.getFile()).arrayBuffer());

/** Every file and folder directly in `folder`. */
const handlesIn = async (
  folder: FileSystemDirectoryHandle,
): Promise<(FileSystemDirectoryHandle | FileSystemFileHandle)[]> => {
  const handles: (FileSystemDirectoryHandle | FileSystemFileHandle)[] = [];
  for await (const handle of folder.values()) handles.push(handle);
  return handles;
};

/** A file found by a listing: its path (NFC), and its spelling on disk. */
type ListedFile = {
  readonly kind: "file";
  readonly path: NotePath;
  readonly spelled: string;
  readonly handle: FileSystemFileHandle;
};

type ListedHandle =
  | ListedFile
  | { readonly kind: "folder"; readonly path: NotePath; readonly spelled: string };

/** What `get` gives for a listed file; undefined when the file is gone since, as if it was never there. */
const ifStillThere = async <T>(
  item: ListedFile,
  get: () => Promise<T>,
): AsyncResult<T | undefined, LocalFolderFailed> => {
  const got = await fromPromise(get, (cause) => cause);
  if (got._tag === "Ok") return got;
  return isMissing(got.error) ? ok(undefined) : err(new LocalFolderFailed(item.spelled, got.error));
};

/**
 * Reads and hashes a file. It asks for the File anew, so the size and time
 * are those of the bytes read, and a change while reading shows next time.
 */
const hashedFile = async (handle: FileSystemFileHandle): Promise<HashCacheEntry> => {
  const file = await handle.getFile();
  const hash = await sha256Hex(new Uint8Array(await file.arrayBuffer()));
  return { hash, size: file.size, modified: cacheTime(file.lastModified) };
};

/**
 * Runs `work` on every item, at most `limit` at a time. The first error is
 * the result: no item is started after it, and those under way end first.
 */
const forEachAtOnce = async <T, E>(
  items: readonly T[],
  limit: number,
  work: (item: T) => AsyncResult<void, E>,
): AsyncResult<void, E> => {
  // The workers take from one iterator, so each item is taken once.
  const queue = items.values();
  let result: Result<void, E> = ok(undefined);
  const worker = async (): Promise<void> => {
    for (const item of queue) {
      const done = await work(item);
      if (done._tag === "Err" && result._tag === "Ok") result = done;
      if (result._tag === "Err") return;
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
  return result;
};

/** Copies the folder `source` into `target`, with everything inside it. */
const copyFolder = async (
  source: FileSystemDirectoryHandle,
  target: FileSystemDirectoryHandle,
): Promise<void> => {
  for await (const handle of source.values()) {
    if (handle.kind === "directory") {
      await copyFolder(handle, await target.getDirectoryHandle(handle.name, { create: true }));
    } else {
      const copy = await target.getFileHandle(handle.name, { create: true });
      const writable = await copy.createWritable();
      await writable.write(await bytesOf(handle));
      await writable.close();
    }
  }
};

/** The folder as a mirror's local side, with what only the app needs of it. */
export interface FileSystemLocalFolder extends LocalFolder {
  /**
   * Once `giveUp` aborts, the listing stops and fails: it never gives some of
   * the files as if they were all, nor saves a hash cache with only those.
   */
  readonly list: (giveUp?: AbortSignal) => AsyncResult<readonly LocalEntry[], LocalFolderFailed>;
  /**
   * Brings the hash cache up to date for the files at `paths` alone, as a
   * listing does for all, and gives the cache. One that cannot be read
   * leaves the cache, and the next listing reads it.
   */
  readonly rehash: (paths: readonly NotePath[]) => Promise<HashCache>;
}

/**
 * The folder `root` as the local side of a mirror. Whether it tells names
 * apart by case is probed by writing a file in its state folder.
 */
export const openFileSystemLocalFolder = async (
  root: FileSystemDirectoryHandle,
): AsyncResult<FileSystemLocalFolder, LocalFolderFailed> => {
  /** Each path as last listed in full (NFC) → its spelling on disk. */
  let onDisk = new Map<string, string>();
  let lastListing: FolderListing | undefined;
  /** The steps every listing has made so far: files and folders found, looked at and read. */
  let listingProgress = 0;

  /** The path on disk for `path`: its listed spelling, or its folder's spelling plus the name. */
  const diskPath = (path: string): string => {
    const known = onDisk.get(path);
    if (known !== undefined) return known;
    const slash = path.lastIndexOf("/");
    return slash === -1 ? path : `${diskPath(path.slice(0, slash))}${path.slice(slash)}`;
  };
  const segmentsOf = (path: string): string[] => diskPath(path).split("/");

  /**
   * The folder at `segments` from the root; undefined when it is missing.
   * With `create`, makes the folders on the way; a file in the way is CannotHoldName.
   */
  const folderAt = async (
    path: NotePath,
    segments: readonly string[],
    create: boolean,
  ): AsyncResult<FileSystemDirectoryHandle | undefined, CannotHoldName | LocalFolderFailed> => {
    let folder = root;
    for (const segment of segments) {
      const next = await fromPromise(
        () => folder.getDirectoryHandle(segment, { create }),
        (cause) => cause,
      );
      if (next._tag === "Ok") {
        folder = next.value;
        continue;
      }
      if (create && isMissing(next.error)) {
        return err(new CannotHoldName(path, "上層有同名的檔案"));
      }
      if (create && isBadName(next.error)) {
        return err(new CannotHoldName(path, `這個系統建立不了這個名稱（${segment}）`));
      }
      if (isMissing(next.error)) return ok(undefined);
      return err(new LocalFolderFailed(path, next.error));
    }
    return ok(folder);
  };

  /** The folder holding `path` (undefined when missing) and the name `path` has in it. */
  const parentOf = async (path: NotePath, create: boolean) => {
    const segments = segmentsOf(path);
    const name = segments.pop() ?? "";
    const folder = await folderAt(path, segments, create);
    return folder._tag === "Err" ? folder : ok({ folder: folder.value, name });
  };

  /** What is at `path`: a file, a folder, or nothing. */
  const entryAt = async (path: NotePath): AsyncResult<Found | undefined, LocalFolderFailed> => {
    const parent = await parentOf(path, false);
    if (parent._tag === "Err") return err(new LocalFolderFailed(path, parent.error));
    const { folder, name } = parent.value;
    if (folder === undefined) return ok(undefined);
    const file = await fromPromise(
      () => folder.getFileHandle(name),
      (cause) => cause,
    );
    if (file._tag === "Ok") return ok({ kind: "file", handle: file.value });
    if (!isMissing(file.error)) return err(new LocalFolderFailed(path, file.error));
    const dir = await fromPromise(
      () => folder.getDirectoryHandle(name),
      (cause) => cause,
    );
    if (dir._tag === "Ok") return ok({ kind: "folder", handle: dir.value });
    if (isMissing(dir.error)) return ok(undefined);
    return err(new LocalFolderFailed(path, dir.error));
  };

  /** The hash of the file at `path`; undefined when nothing is there, FOLDER_HASH for a folder. */
  const currentHash = async (
    path: NotePath,
  ): AsyncResult<ContentHash | undefined, LocalFolderFailed> => {
    const found = await entryAt(path);
    if (found._tag === "Err") return found;
    if (found.value === undefined) return ok(undefined);
    if (found.value.kind === "folder") return ok(FOLDER_HASH);
    const { handle } = found.value;
    const content = await fromPromise(
      async () => sha256Hex(await bytesOf(handle)),
      (cause) => cause,
    );
    if (content._tag === "Ok") return ok(content.value);
    return isMissing(content.error)
      ? ok(undefined)
      : err(new LocalFolderFailed(path, content.error));
  };

  const tempFolder = () =>
    fromPromise(async () => {
      let folder = root;
      for (const segment of TEMP_FOLDER.split("/")) {
        folder = await folder.getDirectoryHandle(segment, { create: true });
      }
      return folder;
    }, failed(TEMP_FOLDER));

  /** Writes `content` to a new file in the state folder, ready to be moved into place. */
  const writeTemp = async (
    content: Uint8Array<ArrayBuffer>,
  ): AsyncResult<
    { readonly handle: FileSystemFileHandle; readonly remove: () => Promise<unknown> },
    LocalFolderFailed
  > => {
    const folder = await tempFolder();
    if (folder._tag === "Err") return folder;
    const name = crypto.randomUUID();
    return fromPromise(async () => {
      const handle = await folder.value.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(content);
      await writable.close();
      const remove = () => folder.value.removeEntry(name).catch(() => undefined);
      return { handle, remove };
    }, failed(TEMP_FOLDER));
  };

  /** The file at `LOCAL_HASH_CACHE_PATH`, made with its folders when `create`. */
  const cacheFile = async (create: boolean): Promise<FileSystemFileHandle> => {
    const segments = LOCAL_HASH_CACHE_PATH.split("/");
    const name = segments.pop() ?? "";
    let folder = root;
    for (const segment of segments) folder = await folder.getDirectoryHandle(segment, { create });
    return folder.getFileHandle(name, { create });
  };

  /**
   * Saves the cache through `createWritable`, which swaps the whole file in
   * on close, so another browser never reads half of it. A cache that cannot be
   * saved only costs reading the files next time, so a failure here is not
   * the listing's.
   */
  const saveCache = async (cache: HashCache): Promise<void> => {
    await fromPromise(
      async () => {
        const writable = await (await cacheFile(true)).createWritable();
        await writable.write(hashCacheText(cache));
        await writable.close();
      },
      () => undefined,
    );
  };

  /** The cache as saved; empty when there is none to read. */
  const readCache = async (): Promise<HashCache> => {
    const text = await fromPromise(
      async () => (await (await cacheFile(false)).getFile()).text(),
      () => undefined,
    );
    return parseHashCache(text._tag === "Ok" ? text.value : undefined);
  };

  const rehash: FileSystemLocalFolder["rehash"] = async (paths) => {
    const cache = await readCache();
    const next = new Map(cache);
    for (const path of paths) {
      next.delete(path);
      const found = await entryAt(path);
      if (found._tag === "Err" || found.value?.kind !== "file") continue;
      const { handle } = found.value;
      const entry = await fromPromise(() => hashedFile(handle), failed(path));
      if (entry._tag === "Ok") next.set(path, entry.value);
    }
    if (!sameHashCache(cache, next)) await saveCache(next);
    return next;
  };

  const list: FileSystemLocalFolder["list"] = async (giveUp) => {
    const spellings = new Map<string, string>();
    const entries: LocalEntry[] = [];
    const cache = await readCache();
    const nextCache = new Map<string, HashCacheEntry>();

    /** The failure the listing ends with once given up; asked before each file, as there may be many. */
    const givenUp = (path: string): Result<void, LocalFolderFailed> =>
      giveUp?.aborted === true ? err(new LocalFolderFailed(path, giveUp.reason)) : ok(undefined);
    /** The folders and files found, in the order they are listed. */
    const found: ListedHandle[] = [];
    const walk = async (
      folder: FileSystemDirectoryHandle,
      relative: string,
    ): AsyncResult<void, LocalFolderFailed> => {
      const handles = await fromPromise(() => handlesIn(folder), failed(relative));
      if (handles._tag === "Err") return handles;
      for (const handle of handles.value) {
        const going = givenUp(relative);
        if (going._tag === "Err") return going;
        listingProgress += 1;
        const spelled = relative === "" ? handle.name : `${relative}/${handle.name}`;
        if (spelled === LOCAL_STATE_FOLDER) continue;
        const parsed = parseNotePath(spelled.normalize("NFC"));
        if (parsed._tag === "Err") continue;
        const path = parsed.value;
        if (handle.kind === "directory") {
          found.push({ kind: "folder", path, spelled });
          const inner = await walk(handle, spelled);
          if (inner._tag === "Err") return inner;
        } else {
          found.push({ kind: "file", path, spelled, handle });
        }
      }
      return ok(undefined);
    };
    const walked = await walk(root, "");
    if (walked._tag === "Err") return walked;

    // Asking for each file's size and time is most of a listing's time, so
    // many are asked for at once.
    const known = new Map<ListedFile, HashCacheEntry>();
    const gone = new Set<ListedFile>();
    const looked = await forEachAtOnce(
      found.filter((item) => item.kind === "file"),
      LIST_CONCURRENCY,
      async (item) => {
        const going = givenUp(item.spelled);
        if (going._tag === "Err") return going;
        const file = await ifStillThere(item, () => item.handle.getFile());
        listingProgress += 1;
        if (file._tag === "Err") return file;
        if (file.value === undefined) {
          gone.add(item);
          return ok(undefined);
        }
        const size = file.value.size;
        const modified = cacheTime(file.value.lastModified);
        const hash = cachedHash(cache, item.path, size, modified);
        if (hash !== undefined) known.set(item, { hash, size, modified });
        return ok(undefined);
      },
    );
    if (looked._tag === "Err") return looked;

    // Contents are read one file at a time, so that a listing without a
    // cache does not hold many large attachments in memory at once.
    let hashed = 0;
    for (const item of found) {
      const going = givenUp(item.spelled);
      if (going._tag === "Err") return going;
      if (item.kind === "folder") {
        spellings.set(item.path, item.spelled);
        entries.push({ kind: "folder", path: item.path });
        continue;
      }
      if (gone.has(item)) continue;
      const cached = known.get(item);
      const entry =
        cached === undefined ? await ifStillThere(item, () => hashedFile(item.handle)) : ok(cached);
      listingProgress += 1;
      if (entry._tag === "Err") return entry;
      if (entry.value === undefined) continue;
      if (cached === undefined) hashed += 1;
      nextCache.set(item.path, entry.value);
      spellings.set(item.path, item.spelled);
      entries.push({ kind: "file", path: item.path, hash: entry.value.hash });
    }
    const whole = givenUp("");
    if (whole._tag === "Err") return whole;
    onDisk = spellings;
    lastListing = { files: nextCache.size, hashed };
    if (!sameHashCache(cache, nextCache)) await saveCache(nextCache);
    return ok(entries);
  };

  const write: LocalFolder["write"] = async (path, content, expected) => {
    const before = await currentHash(path);
    if (before._tag === "Err") return before;
    if (before.value !== expected) return err(new LocalChanged(path));
    const parent = await parentOf(path, true);
    if (parent._tag === "Err") return parent;
    const { folder, name } = parent.value;
    if (folder === undefined) return err(new LocalFolderFailed(path, "no parent folder"));

    if (expected === undefined) {
      // A new file: written aside and moved in whole, so no program sees it half written.
      const temp = await writeTemp(content);
      if (temp._tag === "Err") return temp;
      const again = await currentHash(path);
      if (again._tag === "Err" || again.value !== undefined) {
        await fromPromise(
          () => temp.value.remove(),
          () => undefined,
        );
        return again._tag === "Err" ? again : err(new LocalChanged(path));
      }
      const moved = await fromPromise(
        () => temp.value.handle.move(folder, name),
        (cause) => cause,
      );
      if (moved._tag === "Err") {
        await fromPromise(
          () => temp.value.remove(),
          () => undefined,
        );
        if (isBadName(moved.error)) {
          return err(new CannotHoldName(path, `這個系統建立不了這個名稱（${name}）`));
        }
        return err(new LocalFolderFailed(path, moved.error));
      }
    } else {
      // A file already there: the browser writes a swap file and swaps it in on close.
      const opened = await fromPromise(
        async () => (await folder.getFileHandle(name)).createWritable(),
        failed(path),
      );
      if (opened._tag === "Err") return opened;
      const writable = opened.value;
      const written = await fromPromise(() => writable.write(content), failed(path));
      // Another program may have written the file meanwhile; look again right before the swap.
      const again = written._tag === "Err" ? written : await currentHash(path);
      if (again._tag === "Err" || again.value !== expected) {
        await fromPromise(
          () => writable.abort(),
          () => undefined,
        );
        return again._tag === "Err" ? again : err(new LocalChanged(path));
      }
      const closed = await fromPromise(() => writable.close(), failed(path));
      if (closed._tag === "Err") return closed;
    }
    if (!onDisk.has(path)) onDisk.set(path, diskPath(path));
    return ok(undefined);
  };

  const deleteFile: LocalFolder["deleteFile"] = async (path, expected) => {
    const current = await currentHash(path);
    if (current._tag === "Err") return current;
    if (current.value === undefined) return ok(undefined);
    if (current.value !== expected) return err(new LocalChanged(path));
    const parent = await parentOf(path, false);
    if (parent._tag === "Err") return err(new LocalFolderFailed(path, parent.error));
    const { folder, name } = parent.value;
    if (folder === undefined) return ok(undefined);
    const removed = await fromPromise(
      () => folder.removeEntry(name),
      (cause) => cause,
    );
    if (removed._tag === "Err" && !isMissing(removed.error)) {
      return err(new LocalFolderFailed(path, removed.error));
    }
    onDisk.delete(path);
    return ok(undefined);
  };

  const rename: LocalFolder["rename"] = async (from, to, expected) => {
    const found = await entryAt(from);
    if (found._tag === "Err") return found;
    const source = found.value;
    if (expected === undefined) {
      if (source?.kind !== "folder") return err(new LocalChanged(from));
    } else {
      const current = await currentHash(from);
      if (current._tag === "Err") return current;
      if (source?.kind !== "file" || current.value !== expected) {
        return err(new LocalChanged(from));
      }
    }
    const there = await entryAt(to);
    if (there._tag === "Err") return there;
    if (there.value !== undefined) return err(new LocalChanged(to));
    const parent = await parentOf(to, true);
    if (parent._tag === "Err") return parent;
    const { folder, name } = parent.value;
    if (folder === undefined) return err(new LocalFolderFailed(to, "no parent folder"));

    const moved =
      source.kind === "file"
        ? await fromPromise(
            () => source.handle.move(folder, name),
            (cause) => cause,
          )
        : await moveFolder(from, source.handle, folder, name);
    if (moved._tag === "Err") {
      if (isMissing(moved.error)) return err(new LocalChanged(from));
      if (isBadName(moved.error)) {
        return err(new CannotHoldName(to, `這個系統建立不了這個名稱（${name}）`));
      }
      return err(new LocalFolderFailed(to, moved.error));
    }
    // What was inside keeps its spelling on disk, under the new name.
    const spelledFrom = diskPath(from);
    const spelledTo = diskPath(to);
    for (const [path, spelled] of [...onDisk]) {
      if (path !== from && !path.startsWith(`${from}/`)) continue;
      onDisk.delete(path);
      onDisk.set(
        `${to}${path.slice(from.length)}`,
        `${spelledTo}${spelled.slice(spelledFrom.length)}`,
      );
    }
    onDisk.set(to, spelledTo);
    return ok(undefined);
  };

  /**
   * Moves a folder: in one step where the browser can (Chromium); elsewhere
   * by copying it and then removing the original, which another program may
   * see halfway.
   */
  const moveFolder = async (
    from: NotePath,
    handle: MovableFolder,
    target: FileSystemDirectoryHandle,
    name: string,
  ) => {
    const { move } = handle;
    if (move !== undefined)
      return fromPromise(
        () => move.call(handle, target, name),
        (c) => c,
      );
    return fromPromise(
      async () => {
        await copyFolder(handle, await target.getDirectoryHandle(name, { create: true }));
        const segments = segmentsOf(from);
        const last = segments.pop() ?? "";
        let parent = root;
        for (const segment of segments) parent = await parent.getDirectoryHandle(segment);
        await parent.removeEntry(last, { recursive: true });
      },
      (cause) => cause,
    );
  };

  const createFolder: LocalFolder["createFolder"] = async (path) => {
    const made = await folderAt(path, segmentsOf(path), true);
    return made._tag === "Err" ? made : ok(undefined);
  };

  const deleteFolder: LocalFolder["deleteFolder"] = async (path) => {
    const parent = await parentOf(path, false);
    if (parent._tag === "Err") return err(new LocalFolderFailed(path, parent.error));
    const { folder, name } = parent.value;
    if (folder === undefined) return ok(undefined);
    const removed = await fromPromise(
      () => folder.removeEntry(name),
      (cause) => cause,
    );
    if (removed._tag === "Ok") {
      onDisk.delete(path);
      return ok(undefined);
    }
    if (isMissing(removed.error)) return ok(undefined);
    // Without `recursive`, removing a folder with anything in it is refused.
    if (
      removed.error instanceof DOMException &&
      removed.error.name === "InvalidModificationError"
    ) {
      return err(new FolderNotEmpty(path));
    }
    return err(new LocalFolderFailed(path, removed.error));
  };

  const read: LocalFolder["read"] = async (path) => {
    const found = await entryAt(path);
    if (found._tag === "Err") return found;
    if (found.value?.kind !== "file") return err(new FileNotFound(path));
    const { handle } = found.value;
    const content = await fromPromise(
      () => bytesOf(handle),
      (cause) => cause,
    );
    if (content._tag === "Ok") return ok(content.value);
    return isMissing(content.error)
      ? err(new FileNotFound(path))
      : err(new LocalFolderFailed(path, content.error));
  };

  const caseSensitive = await probeCaseSensitive(tempFolder);
  if (caseSensitive._tag === "Err") return caseSensitive;
  return ok({
    caseSensitive: caseSensitive.value,
    list,
    lastListing: () => lastListing,
    listingProgress: () => listingProgress,
    rehash,
    // Kushi may be saving the file in another tab, where one is merged: read
    // while it is being made, it would be empty.
    read: (path) => inTurn(root.name, path, () => read(path)),
    write: (path, ...rest) => inTurn(root.name, path, () => write(path, ...rest)),
    deleteFile: (path, expected) => inTurn(root.name, path, () => deleteFile(path, expected)),
    rename,
    createFolder,
    deleteFolder,
  });
};

/**
 * Whether the folder tells names apart by case: writes a probe file in the
 * device's state folder and looks for it in upper case.
 */
const probeCaseSensitive = async (
  tempFolder: () => AsyncResult<FileSystemDirectoryHandle, LocalFolderFailed>,
): AsyncResult<boolean, LocalFolderFailed> => {
  const folder = await tempFolder();
  if (folder._tag === "Err") return folder;
  const dir = folder.value;
  const name = `case-probe-${crypto.randomUUID()}`;
  return fromPromise(async () => {
    await dir.getFileHandle(name, { create: true });
    const found = await dir.getFileHandle(name.toUpperCase()).then(
      () => true,
      () => false,
    );
    await dir.removeEntry(name);
    return !found;
  }, failed(TEMP_FOLDER));
};
