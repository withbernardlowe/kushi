// The local side of the mirror on the file system. Another program
// (Obsidian, Kushi in local mode) may have the folder open, so a write goes
// to a temporary file first and is renamed into place: nobody reads half a
// file. Paths are compared in NFC; a name stored in NFD (as macOS may store
// it) keeps its own spelling on disk.
import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rmdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { type AsyncResult, err, fromPromise, ok } from "@kushi/core/lib/result/index.ts";
import {
  FileNotFound,
  FolderNotEmpty,
  type NotePath,
  parseNotePath,
} from "@kushi/core/core/vault/index.ts";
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
  type LocalEntry,
  type LocalFolder,
  LocalChanged,
  LocalFolderFailed,
  type FolderListing,
} from "@kushi/core/sync/local-folder.ts";
import type { ContentHash } from "@kushi/core/sync/protocol.ts";
import { pathProblem } from "./file-names.ts";

/** The error code Node gives a failed file system call (`ENOENT`, …). */
export const codeOf = (cause: unknown): string | undefined =>
  typeof cause === "object" && cause !== null && "code" in cause && typeof cause.code === "string"
    ? cause.code
    : undefined;

const hashOf = (content: Uint8Array): ContentHash =>
  createHash("sha256").update(content).digest("hex");

const failed = (path: string) => (cause: unknown) => new LocalFolderFailed(path, cause);

/** What `currentHash` gives for a folder: a value no hash can be. */
const FOLDER_HASH = "(a folder)";

/** Where temporary files wait before they are renamed into place: inside the folder, so rename stays on one disk. */
const TEMP_FOLDER = `${LOCAL_STATE_FOLDER}/tmp`;

export type NodeFolderOptions = {
  /** The platform whose naming rules apply (`process.platform`). */
  readonly platform: string;
  readonly caseSensitive: boolean;
};

/** The folder at `root` as the local side of a mirror. */
export const createNodeLocalFolder = (root: string, options: NodeFolderOptions): LocalFolder => {
  /** Each path as listed (NFC) → its spelling on disk. */
  const onDisk = new Map<string, string>();

  /** The path on disk for `path`: its listed spelling, or its folder's spelling plus the name. */
  const diskPath = (path: string): string => {
    const known = onDisk.get(path);
    if (known !== undefined) return known;
    const slash = path.lastIndexOf("/");
    return slash === -1 ? path : `${diskPath(path.slice(0, slash))}${path.slice(slash)}`;
  };
  const absolute = (path: string) => join(root, ...diskPath(path).split("/"));

  /**
   * The hash of the file at `path`; undefined when none is there, and a
   * value no hash can be when a folder is.
   */
  const currentHash = async (
    path: string,
  ): AsyncResult<ContentHash | undefined, LocalFolderFailed> => {
    const read = await fromPromise(readFile(absolute(path)), (cause) => cause);
    if (read._tag === "Ok") return ok(hashOf(read.value));
    const code = codeOf(read.error);
    if (code === "ENOENT" || code === "ENOTDIR") return ok(undefined);
    if (code === "EISDIR") return ok(FOLDER_HASH);
    return err(new LocalFolderFailed(path, read.error));
  };

  let lastListing: FolderListing | undefined;
  /** The steps every listing has made so far: files and folders found, looked at and read. */
  let listingProgress = 0;

  const list = async (): AsyncResult<readonly LocalEntry[], LocalFolderFailed> => {
    onDisk.clear();
    const entries: LocalEntry[] = [];
    const cachePath = join(root, ...LOCAL_HASH_CACHE_PATH.split("/"));
    const cacheText = await fromPromise(readFile(cachePath, "utf8"), () => undefined);
    const cache = parseHashCache(cacheText._tag === "Ok" ? cacheText.value : undefined);
    const nextCache = new Map<string, HashCacheEntry>();
    let hashed = 0;

    /**
     * The hash of the file at `absolutePath`, from the cache while its size
     * and time are unchanged; undefined when it is gone. Its size and time
     * are taken before it is read, so a change while reading shows next time.
     */
    const fileHash = async (
      absolutePath: string,
      path: NotePath,
      spelled: string,
    ): AsyncResult<ContentHash | undefined, LocalFolderFailed> => {
      const stats = await fromPromise(stat(absolutePath), failed(spelled));
      listingProgress += 1;
      if (stats._tag === "Err") {
        return codeOf(stats.error.cause) === "ENOENT" ? ok(undefined) : stats;
      }
      const size = stats.value.size;
      const modified = cacheTime(stats.value.mtimeMs);
      let hash = cachedHash(cache, path, size, modified);
      if (hash === undefined) {
        const content = await fromPromise(readFile(absolutePath), failed(spelled));
        listingProgress += 1;
        if (content._tag === "Err") {
          return codeOf(content.error.cause) === "ENOENT" ? ok(undefined) : content;
        }
        hash = hashOf(content.value);
        hashed += 1;
      }
      nextCache.set(path, { hash, size, modified });
      return ok(hash);
    };
    const walk = async (relative: string): AsyncResult<void, LocalFolderFailed> => {
      const dir = relative === "" ? root : join(root, ...relative.split("/"));
      const listed = await fromPromise(readdir(dir, { withFileTypes: true }), failed(relative));
      if (listed._tag === "Err") return listed;
      for (const dirent of listed.value) {
        listingProgress += 1;
        const spelled = relative === "" ? dirent.name : `${relative}/${dirent.name}`;
        if (spelled === LOCAL_STATE_FOLDER) continue;
        const parsed = parseNotePath(spelled.normalize("NFC"));
        if (parsed._tag === "Err") continue;
        const path = parsed.value;
        if (dirent.isDirectory()) {
          onDisk.set(path, spelled);
          entries.push({ kind: "folder", path });
          const inner = await walk(spelled);
          if (inner._tag === "Err") return inner;
        } else if (dirent.isFile()) {
          const hash = await fileHash(join(dir, dirent.name), path, spelled);
          if (hash._tag === "Err") return hash;
          // Gone since the listing: as if it was never there.
          if (hash.value === undefined) continue;
          onDisk.set(path, spelled);
          entries.push({ kind: "file", path, hash: hash.value });
        }
      }
      return ok(undefined);
    };
    const walked = await walk("");
    if (walked._tag === "Err") return walked;
    if (!sameHashCache(cache, nextCache)) await saveCache(cachePath, nextCache);
    lastListing = { files: nextCache.size, hashed };
    return ok(entries);
  };

  /**
   * Puts the cache in place by rename, so the app never reads half of it.
   * A cache that cannot be saved only costs reading the files next time,
   * so a failure here is not the listing's.
   */
  const saveCache = async (cachePath: string, cache: HashCache): Promise<void> => {
    const tempDir = join(root, ...TEMP_FOLDER.split("/"));
    const temp = join(tempDir, randomUUID());
    const saved = await fromPromise(
      (async () => {
        await mkdir(tempDir, { recursive: true });
        await writeFile(temp, hashCacheText(cache));
        await rename(temp, cachePath);
      })(),
      (cause) => cause,
    );
    if (saved._tag === "Err") await fromPromise(unlink(temp), () => undefined);
  };

  const cannotHold = (path: NotePath): CannotHoldName | undefined => {
    const problem = pathProblem(path, options.platform);
    return problem === undefined ? undefined : new CannotHoldName(path, problem);
  };

  const makeFolders = async (
    path: NotePath,
    dir: string,
  ): AsyncResult<void, CannotHoldName | LocalFolderFailed> => {
    const made = await fromPromise(mkdir(dir, { recursive: true }), (cause) => cause);
    if (made._tag === "Ok") return ok(undefined);
    const code = codeOf(made.error);
    if (code === "ENOTDIR" || code === "EEXIST") {
      return err(new CannotHoldName(path, "上層有同名的檔案"));
    }
    return err(new LocalFolderFailed(path, made.error));
  };

  return {
    caseSensitive: options.caseSensitive,
    list,
    lastListing: () => lastListing,
    listingProgress: () => listingProgress,
    read: async (path) => {
      const read = await fromPromise(readFile(absolute(path)), (cause) => cause);
      if (read._tag === "Ok") return ok(new Uint8Array(read.value));
      const code = codeOf(read.error);
      if (code === "ENOENT" || code === "EISDIR") return err(new FileNotFound(path));
      return err(new LocalFolderFailed(path, read.error));
    },
    write: async (path, content, expected) => {
      const problem = cannotHold(path);
      if (problem !== undefined) return err(problem);
      const before = await currentHash(path);
      if (before._tag === "Err") return before;
      if (before.value !== expected) return err(new LocalChanged(path));

      const target = absolute(path);
      const parent = join(target, "..");
      const folders = await makeFolders(path, parent);
      if (folders._tag === "Err") return folders;
      const tempDir = join(root, ...TEMP_FOLDER.split("/"));
      const tempMade = await fromPromise(mkdir(tempDir, { recursive: true }), failed(TEMP_FOLDER));
      if (tempMade._tag === "Err") return tempMade;
      const temp = join(tempDir, randomUUID());
      const written = await fromPromise(writeFile(temp, content), failed(path));
      if (written._tag === "Err") return written;

      // Another program may have written the file meanwhile; look again
      // right before the rename.
      const again = await currentHash(path);
      if (again._tag === "Err" || again.value !== expected) {
        await fromPromise(unlink(temp), () => undefined);
        return again._tag === "Err" ? again : err(new LocalChanged(path));
      }
      const renamed = await fromPromise(rename(temp, target), (cause) => cause);
      if (renamed._tag === "Err") {
        await fromPromise(unlink(temp), () => undefined);
        const code = codeOf(renamed.error);
        if (code === "EINVAL" || code === "ENOENT" || code === "ENAMETOOLONG") {
          return err(new CannotHoldName(path, `這個系統建立不了這個名稱（${code}）`));
        }
        return err(new LocalFolderFailed(path, renamed.error));
      }
      if (!onDisk.has(path)) onDisk.set(path, diskPath(path));
      return ok(undefined);
    },
    deleteFile: async (path, expected) => {
      const current = await currentHash(path);
      if (current._tag === "Err") return current;
      if (current.value === undefined) return ok(undefined);
      if (current.value !== expected) return err(new LocalChanged(path));
      const removed = await fromPromise(unlink(absolute(path)), (cause) => cause);
      if (removed._tag === "Err" && codeOf(removed.error) !== "ENOENT") {
        return err(new LocalFolderFailed(path, removed.error));
      }
      onDisk.delete(path);
      return ok(undefined);
    },
    rename: async (from, to, expected) => {
      const problem = cannotHold(to);
      if (problem !== undefined) return err(problem);
      const current = await currentHash(from);
      if (current._tag === "Err") return current;
      const isFolder = current.value === FOLDER_HASH;
      if (expected === undefined ? !isFolder : current.value !== expected) {
        return err(new LocalChanged(from));
      }
      const there = await fromPromise(lstat(absolute(to)), (cause) => cause);
      if (there._tag === "Ok") return err(new LocalChanged(to));
      if (codeOf(there.error) !== "ENOENT") return err(new LocalFolderFailed(to, there.error));

      const target = absolute(to);
      const folders = await makeFolders(to, join(target, ".."));
      if (folders._tag === "Err") return folders;
      const source = absolute(from);
      const renamed = await fromPromise(rename(source, target), (cause) => cause);
      if (renamed._tag === "Err") {
        const code = codeOf(renamed.error);
        if (code === "ENOENT") return err(new LocalChanged(from));
        if (code === "EINVAL" || code === "ENAMETOOLONG") {
          return err(new CannotHoldName(to, `這個系統建立不了這個名稱（${code}）`));
        }
        return err(new LocalFolderFailed(to, renamed.error));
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
    },
    createFolder: async (path) => {
      const problem = cannotHold(path);
      if (problem !== undefined) return err(problem);
      return makeFolders(path, absolute(path));
    },
    deleteFolder: async (path) => {
      const removed = await fromPromise(rmdir(absolute(path)), (cause) => cause);
      if (removed._tag === "Ok") {
        onDisk.delete(path);
        return ok(undefined);
      }
      const code = codeOf(removed.error);
      if (code === "ENOENT") return ok(undefined);
      if (code === "ENOTEMPTY" || code === "EEXIST") return err(new FolderNotEmpty(path));
      return err(new LocalFolderFailed(path, removed.error));
    },
  };
};

/**
 * Whether the file system under `root` tells names apart by case: writes a
 * probe file in the device's state folder and looks for it in upper case.
 */
export const probeCaseSensitive = async (root: string): AsyncResult<boolean, LocalFolderFailed> => {
  const dir = join(root, ...TEMP_FOLDER.split("/"));
  const made = await fromPromise(mkdir(dir, { recursive: true }), failed(TEMP_FOLDER));
  if (made._tag === "Err") return made;
  const name = `case-probe-${randomUUID()}`;
  const written = await fromPromise(writeFile(join(dir, name), ""), failed(TEMP_FOLDER));
  if (written._tag === "Err") return written;
  const found = await fromPromise(readFile(join(dir, name.toUpperCase())), () => undefined);
  await fromPromise(unlink(join(dir, name)), () => undefined);
  return ok(found._tag === "Err");
};

/** How the CLI opens a folder as the local side of a mirror. */
export type OpenFolder = (
  root: string,
  options: { readonly platform: string; readonly caseSensitive: boolean | undefined },
) => AsyncResult<LocalFolder, LocalFolderFailed>;

/** Opens the folder at `root` on disk, probing its case sensitivity unless given. */
export const openNodeFolder: OpenFolder = async (root, options) => {
  let caseSensitive = options.caseSensitive;
  if (caseSensitive === undefined) {
    const probed = await probeCaseSensitive(root);
    if (probed._tag === "Err") return probed;
    caseSensitive = probed.value;
  }
  return ok(createNodeLocalFolder(root, { platform: options.platform, caseSensitive }));
};
