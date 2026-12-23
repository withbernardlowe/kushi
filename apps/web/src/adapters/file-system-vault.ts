import {
  AlreadyExists,
  ChangedOutside,
  childPath,
  FileNotFound,
  FolderNotEmpty,
  folderOf,
  isDotEntry,
  type FileVersion,
  nameOf,
  type NotePath,
  NotUtf8,
  sameVersion,
  type Vault,
  VaultAccessFailed,
  type VaultEntry,
} from "@kushi/core/core/vault/index.ts";
import { mergerFor } from "@kushi/core/core/tasks/index.ts";
import {
  type AsyncResult,
  err,
  fail,
  fromPromise,
  gen,
  ok,
  type Result,
  tryCatch,
} from "@kushi/core/lib/result/index.ts";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { sha256Hex } from "./sha256.ts";

/** What File System Access throws when a path is missing or names the wrong kind of entry. */
const isMissing = (cause: unknown): boolean =>
  cause instanceof DOMException &&
  (cause.name === "NotFoundError" || cause.name === "TypeMismatchError");

/** The file `handle` as listed; undefined when it is gone since its folder was read. */
const listFile = async (
  handle: FileSystemFileHandle,
  path: NotePath,
): Promise<VaultEntry | undefined> => {
  const file = await fromPromise(
    () => handle.getFile(),
    (cause) => cause,
  );
  if (file._tag === "Err" && isMissing(file.error)) return undefined;
  return {
    kind: "file",
    name: handle.name,
    path,
    // A file that cannot be read now (locked by another program) is listed all the same.
    ...(file._tag === "Ok"
      ? { modifiedAt: file.value.lastModified, version: versionOf(file.value) }
      : {}),
  };
};

/**
 * What is in `folder`. Its files are asked for their times together: one at
 * a time is slow with thousands.
 */
const listFolder = async (
  folder: FileSystemDirectoryHandle,
  path: NotePath | undefined,
): Promise<VaultEntry[]> => {
  const entries: Promise<VaultEntry | undefined>[] = [];
  for await (const handle of folder.values()) {
    // Dot entries (`.git`, `.obsidian`) are not the vault's notes: never walked into.
    if (isDotEntry(handle.name)) continue;
    const entryPath = childPath(path, handle.name);
    if (handle.kind === "directory") {
      const children = await listFolder(handle, entryPath);
      entries.push(
        Promise.resolve({ kind: "folder", name: handle.name, path: entryPath, children }),
      );
    } else entries.push(listFile(handle, entryPath));
  }
  return (await Promise.all(entries)).filter((entry) => entry !== undefined);
};

/** Any other failure of File System Access: the folder could not be reached as asked. */
const accessFailed = (cause: unknown) => new VaultAccessFailed(cause);

const missingOrFailed = (path: NotePath) => (cause: unknown) =>
  isMissing(cause) ? new FileNotFound(path) : accessFailed(cause);

/**
 * Follows `path` from `root` to the folder it is in, and gives its name
 * there; with `create`, makes the folders on the way that are missing.
 */
const parentOf = async (
  root: FileSystemDirectoryHandle,
  path: NotePath,
  options: { readonly create?: boolean } = {},
): AsyncResult<
  { readonly folder: FileSystemDirectoryHandle; readonly name: string },
  FileNotFound | VaultAccessFailed
> => {
  const segments = path.split("/");
  const name = segments.pop() ?? "";
  let folder = root;
  for (const segment of segments) {
    const next = await fromPromise(
      () => folder.getDirectoryHandle(segment, options),
      missingOrFailed(path),
    );
    if (next._tag === "Err") return next;
    folder = next.value;
  }
  return ok({ folder, name });
};

/** Follows `path` from `root` to its file's handle; a missing step is FileNotFound. */
const handleAt = (root: FileSystemDirectoryHandle, path: NotePath) =>
  gen(async function* () {
    const { folder, name } = yield* await parentOf(root, path);
    return yield* await fromPromise(() => folder.getFileHandle(name), missingOrFailed(path));
  });

/** Whether `folder` holds a file or folder named `name`. */
const holds = async (folder: FileSystemDirectoryHandle, name: string): Promise<boolean> => {
  for await (const key of folder.keys()) if (key === name) return true;
  return false;
};

/** A name as macOS and Windows tell names apart: not by case, nor, on macOS, by Unicode form. */
const nameKey = (name: string): string => name.normalize("NFC").toLowerCase();

/**
 * Whether a file put in `folder` as `name` could write over one there: a
 * name that differs only in case is the same file on macOS and Windows, and
 * File System Access does not say which kind of file system it is on. Not
 * counted: `except`, the name in `folder` of the file being moved, so a
 * rename may change the case alone.
 */
const wouldOverwrite = async (
  folder: FileSystemDirectoryHandle,
  name: string,
  except?: string,
): Promise<boolean> => {
  for await (const key of folder.keys()) {
    if (key === name || (key !== except && nameKey(key) === nameKey(name))) return true;
  }
  return false;
};

/** The file at `path` as it is now. */
const fileAt = (root: FileSystemDirectoryHandle, path: NotePath) =>
  gen(async function* () {
    const handle = yield* await handleAt(root, path);
    return yield* await fromPromise(() => handle.getFile(), missingOrFailed(path));
  });

/** The file at `path` and its bytes, read together so the version is the one the bytes have. */
const contentAt = (root: FileSystemDirectoryHandle, path: NotePath) =>
  gen(async function* () {
    const file = yield* await fileAt(root, path);
    const buffer = yield* await fromPromise(() => file.arrayBuffer(), accessFailed);
    return { file, bytes: new Uint8Array(buffer) };
  });

/** A file's version: its modification time (ms) and size in bytes; either changes when something writes it. */
export const versionAt = (modified: number, size: number): FileVersion => ({
  token: `${modified}:${size}`,
});

const versionOf = (file: File): FileVersion => versionAt(file.lastModified, file.size);

/** The version of a file that is merged (`mergerFor`): what is in it. */
const versionOfContent = async (bytes: Uint8Array<ArrayBuffer>): Promise<FileVersion> => ({
  token: `sha256:${await sha256Hex(bytes)}`,
});

/**
 * The version of `file`, at `path`. One that is merged is told by what is in
 * it: a status changed writes as many bytes, and two tabs may write within
 * one tick of the file system's clock, so time and size could miss a change.
 */
const versionAtPath = (path: NotePath, file: File): AsyncResult<FileVersion, VaultAccessFailed> =>
  mergerFor(path) === undefined
    ? Promise.resolve(ok(versionOf(file)))
    : fromPromise(
        async () => versionOfContent(new Uint8Array(await file.arrayBuffer())),
        accessFailed,
      );

/**
 * The version `text`, just written at `path` through `handle`, has. For one
 * that is merged it is this text's, never that of what another program wrote
 * right after it.
 */
const versionWritten = (path: NotePath, handle: FileSystemFileHandle, text: string) =>
  gen(async function* () {
    if (mergerFor(path) !== undefined) return await versionOfContent(encodeUtf8(text));
    return versionOf(yield* await fromPromise(() => handle.getFile(), missingOrFailed(path)));
  });

/**
 * Runs `turn`, which looks at the file at `path`, and may then write it. A file
 * that is merged is written by every tab, and by the sync of a Local Copy
 * (本機副本) in any of them, so they take turns: none writes between another's
 * look and its write, or looks at one half made. `root` is the folder's name.
 */
export const inTurn = <T>(root: string, path: NotePath, turn: () => Promise<T>): Promise<T> =>
  mergerFor(path) === undefined
    ? turn()
    : navigator.locks.request(`kushi-write ${root}/${path}`, turn);

/** Ok when the file is still at the version a write was based on. */
export const unchangedSince = (
  path: NotePath,
  current: FileVersion,
  expected: FileVersion,
): Result<void, ChangedOutside> =>
  sameVersion(current, expected) ? ok(undefined) : err(new ChangedOutside(path));

/** Ok when nothing is at `path` yet, so a new note or a moved file can go there. */
const nothingAt = (path: NotePath, taken: boolean): Result<void, AlreadyExists> =>
  taken ? err(new AlreadyExists(path)) : ok(undefined);

/** Whether nothing is in `folder`, dot entries counted: removing it would lose nothing. */
const isEmpty = async (folder: FileSystemDirectoryHandle): Promise<boolean> => {
  for await (const _ of folder.keys()) return false;
  return true;
};

/** Ok when nothing is in the folder at `path`, so removing it loses nothing. */
const emptyAt = (path: NotePath, empty: boolean): Result<void, FolderNotEmpty> =>
  empty ? ok(undefined) : err(new FolderNotEmpty(path));

/** Replaces the file's bytes; the browser swaps them in only once all are written. */
const replaceBytes = async (
  handle: FileSystemFileHandle,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<void> => {
  const writable = await handle.createWritable();
  await writable.write(bytes).then(
    () => writable.close(),
    async (cause: unknown) => {
      await writable.abort();
      return Promise.reject(cause);
    },
  );
};

declare global {
  interface FileSystemFileHandle {
    /**
     * Moves the file into `folder` as `name`. In Chromium and in OPFS in
     * Firefox; not in lib.dom yet. It may write over a file already there,
     * so callers check first.
     */
    move(folder: FileSystemDirectoryHandle, name: string): Promise<void>;
  }
}

/**
 * The vault in a folder on this computer, through File System Access (local
 * mode only: the API is Chromium's, see docs/agents/coding-standards.md).
 */
export const fileSystemVault = (root: FileSystemDirectoryHandle): Vault => ({
  name: root.name,
  listTree: () => fromPromise(() => listFolder(root, undefined), accessFailed),
  readNote: (path) =>
    gen(async function* () {
      const { file, bytes } = yield* await contentAt(root, path);
      // Strict UTF-8, and a BOM kept as U+FEFF so the text maps back to the same bytes.
      const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
      const text = yield* tryCatch(
        () => decoder.decode(bytes),
        () => new NotUtf8(path),
      );
      return {
        text,
        version: mergerFor(path) === undefined ? versionOf(file) : await versionOfContent(bytes),
      };
    }),
  readBytes: (path) =>
    gen(async function* () {
      return (yield* await contentAt(root, path)).bytes;
    }),
  writeNote: (path, text, expected) =>
    inTurn(root.name, path, () =>
      gen(async function* () {
        const handle = yield* await handleAt(root, path);
        const file = yield* await fromPromise(() => handle.getFile(), missingOrFailed(path));
        yield* unchangedSince(path, yield* await versionAtPath(path, file), expected);
        yield* await fromPromise(
          () => replaceBytes(handle, encodeUtf8(text)),
          missingOrFailed(path),
        );
        return yield* await versionWritten(path, handle, text);
      }),
    ),
  createNote: (path, text) =>
    inTurn(root.name, path, () =>
      gen(async function* () {
        const { folder, name } = yield* await parentOf(root, path, { create: true });
        const taken = yield* await fromPromise(() => wouldOverwrite(folder, name), accessFailed);
        yield* nothingAt(path, taken);
        const handle = yield* await fromPromise(
          () => folder.getFileHandle(name, { create: true }),
          accessFailed,
        );
        yield* await fromPromise(() => replaceBytes(handle, encodeUtf8(text)), accessFailed);
        return yield* await versionWritten(path, handle, text);
      }),
    ),
  createFile: (path, bytes) =>
    gen(async function* () {
      const { folder, name } = yield* await parentOf(root, path, { create: true });
      yield* nothingAt(
        path,
        yield* await fromPromise(() => wouldOverwrite(folder, name), accessFailed),
      );
      // Written whole under a dot name the vault does not list, then renamed:
      // an import cut short never leaves a partial file at `path`.
      const temporary = `.${name}.kushi-${crypto.randomUUID()}`;
      const handle = yield* await fromPromise(
        () => folder.getFileHandle(temporary, { create: true }),
        accessFailed,
      );
      const moved = await gen(async function* () {
        yield* await fromPromise(() => replaceBytes(handle, bytes), accessFailed);
        // `move` may write over a file, so the name is checked again right before.
        yield* nothingAt(
          path,
          yield* await fromPromise(() => wouldOverwrite(folder, name), accessFailed),
        );
        yield* await fromPromise(() => handle.move(folder, name), accessFailed);
        return undefined;
      });
      if (moved._tag === "Err") {
        // Whether the leftover goes or not, the vault does not list it.
        await fromPromise(() => folder.removeEntry(temporary), accessFailed);
        return yield* fail(moved.error);
      }
      return versionOf(yield* await fromPromise(() => handle.getFile(), accessFailed));
    }),
  readVersion: (path) =>
    gen(async function* () {
      return yield* await versionAtPath(path, yield* await fileAt(root, path));
    }),
  moveFile: (from, to, expected) =>
    gen(async function* () {
      const handle = yield* await handleAt(root, from);
      const file = yield* await fromPromise(() => handle.getFile(), missingOrFailed(from));
      yield* unchangedSince(from, yield* await versionAtPath(from, file), expected);
      const { folder, name } = yield* await parentOf(root, to, { create: true });
      const renamed = folderOf(from) === folderOf(to) ? nameOf(from) : undefined;
      const taken = yield* await fromPromise(
        () => wouldOverwrite(folder, name, renamed),
        accessFailed,
      );
      yield* nothingAt(to, taken);
      yield* await fromPromise(() => handle.move(folder, name), missingOrFailed(from));
      return undefined;
    }),
  createFolder: (path) =>
    gen(async function* () {
      const { folder, name } = yield* await parentOf(root, path, { create: true });
      const taken = yield* await fromPromise(() => holds(folder, name), accessFailed);
      yield* nothingAt(path, taken);
      yield* await fromPromise(
        () => folder.getDirectoryHandle(name, { create: true }),
        accessFailed,
      );
      return undefined;
    }),
  removeEmptyFolder: (path) =>
    gen(async function* () {
      const { folder, name } = yield* await parentOf(root, path);
      const handle = yield* await fromPromise(
        () => folder.getDirectoryHandle(name),
        missingOrFailed(path),
      );
      // Without `recursive`, removing a folder with anything in it throws; checked first to say so.
      const empty = yield* await fromPromise(() => isEmpty(handle), accessFailed);
      yield* emptyAt(path, empty);
      yield* await fromPromise(() => folder.removeEntry(name), missingOrFailed(path));
      return undefined;
    }),
});
