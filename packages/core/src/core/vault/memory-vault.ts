import { err, match, ok, panic, type Result } from "../../lib/result/index.ts";
import { decodeUtf8, encodeUtf8, type InvalidUtf8 } from "../../lib/utf8/index.ts";
import {
  childPath,
  folderOf,
  foldersAbove,
  type NotePath,
  nameOf,
  parseNotePath,
} from "./note-path.ts";
import {
  AlreadyExists,
  ChangedOutside,
  type FileVersion,
  FileNotFound,
  FolderNotEmpty,
  isDotEntry,
  NotUtf8,
  sameVersion,
  type Vault,
  VaultAccessFailed,
  type VaultEntry,
} from "./vault.ts";

/** What a file holds: text, stored as UTF-8, or bytes stored as they are (an image). */
export type FileContent = string | Uint8Array<ArrayBuffer>;

/** The bytes a file holding `content` has. */
const bytesOf = (content: FileContent): Uint8Array<ArrayBuffer> =>
  typeof content === "string" ? encodeUtf8(content) : content.slice();

/** The text of `content`, or InvalidUtf8 when its bytes are not UTF-8; a BOM stays as U+FEFF. */
const textIn = (content: FileContent): Result<string, InvalidUtf8> =>
  typeof content === "string" ? ok(content) : decodeUtf8(content);

const parsePath = (raw: string): NotePath =>
  match(parseNotePath(raw), {
    Ok: ({ value }) => value,
    Err: () => panic(`"${raw}" is not a path a memory vault can hold`),
  });

/** Every folder above the file or folder at `raw`. */
const parentsOf = (raw: string): NotePath[] => foldersAbove(parsePath(raw));

/** What a memory vault starts with: its name, files (content by path) and empty folders. */
export type MemoryVaultSeed = {
  readonly name: string;
  readonly files: Readonly<Record<string, FileContent>>;
  readonly folders?: readonly string[];
};

/**
 * A vault kept in memory, for tests and for looking at the app without a
 * real folder. Behaves like the adapters for real storage (see
 * `describeVaultContract`), and lets tests reach past Kushi: look at a
 * file, create, change or delete it as another app (Obsidian, git) would,
 * make writes fail.
 */
export type MemoryVault = Vault & {
  /** The text of the file at `path` now, or undefined when there is none or it is not UTF-8. */
  readonly textOf: (path: string) => string | undefined;
  /** The size in bytes of the file at `path` now, or undefined when there is none. */
  readonly sizeOf: (path: string) => number | undefined;
  /** The version of the file at `path` now, or undefined when there is none. */
  readonly versionOf: (path: string) => FileVersion | undefined;
  /**
   * Creates or overwrites the file at `path`, with its folders, as if from
   * outside, giving it a new version: last modified now, or at `modified`.
   */
  readonly writeOutside: (path: string, content: FileContent, modified?: Date) => void;
  /** Deletes the file at `path` as if from outside; a folder left empty goes too. */
  readonly deleteOutside: (path: string) => void;
  /** From now on every write fails with VaultAccessFailed, until called with false. */
  readonly failWrites: (fail: boolean) => void;
  /**
   * Changes the file at `path` to `content` as if from outside, just before
   * Kushi next writes or moves it: after Kushi read its version, so that
   * write or move finds it changed.
   */
  readonly changeBeforeNextWrite: (path: string, content: FileContent) => void;
};

/** A memory vault holding `seed`; `now` gives the time each write is recorded at, in milliseconds. */
export const createMemoryVault = (
  seed: MemoryVaultSeed,
  now: () => number = Date.now,
): MemoryVault => {
  // Counts the changes, so versions differ even when the time does not.
  let changesMade = 0;
  const files = new Map<
    string,
    { content: FileContent; version: FileVersion; modifiedAt: number }
  >();
  const store = (path: string, content: FileContent, modifiedAt = now()): FileVersion => {
    parsePath(path);
    changesMade += 1;
    // Bytes are copied, so a caller changing its array later does not change the file.
    const kept = typeof content === "string" ? content : content.slice();
    const version = { token: String(changesMade) };
    files.set(path, { content: kept, version, modifiedAt });
    return version;
  };
  for (const [path, content] of Object.entries(seed.files)) store(path, content);
  let writesFail = false;
  /** What every write gives while writes fail (`failWrites`). */
  const writesFailNow = () => err(new VaultAccessFailed("writes fail in this memory vault"));
  /** Changes to make outside just before Kushi next writes or moves the file, by path. */
  const changes = new Map<string, FileContent>();
  const changeIfAsked = (path: string) => {
    const content = changes.get(path);
    if (content === undefined) return;
    changes.delete(path);
    store(path, content);
  };
  /**
   * Folders that stay with nothing in them, with every folder above them:
   * those seeded, created, or left by a file moved out. Folders above files
   * are there anyway.
   */
  const kept = new Set<string>();
  const keep = (path: NotePath) => {
    for (const folder of [...foldersAbove(path), path]) kept.add(folder);
  };
  for (const raw of seed.folders ?? []) keep(parsePath(raw));

  const folders = (): Set<string> => new Set([...kept, ...[...files.keys()].flatMap(parentsOf)]);

  const entriesIn = (parent: NotePath | undefined, allFolders: Set<string>): VaultEntry[] => {
    // A dot entry is left out, and what is inside it is never reached.
    const isChild = (path: string) =>
      !isDotEntry(nameOf(parsePath(path))) &&
      (parent === undefined
        ? !path.includes("/")
        : path.startsWith(`${parent}/`) && !path.slice(parent.length + 1).includes("/"));
    const folderEntries = [...allFolders].filter(isChild).map((raw): VaultEntry => {
      const path = childPath(parent, nameOf(parsePath(raw)));
      return { kind: "folder", name: nameOf(path), path, children: entriesIn(path, allFolders) };
    });
    const fileEntries = [...files].flatMap(([raw, { modifiedAt, version }]): VaultEntry[] => {
      if (!isChild(raw)) return [];
      const path = parsePath(raw);
      return [{ kind: "file", name: nameOf(path), path, modifiedAt, version }];
    });
    return [...folderEntries, ...fileEntries];
  };

  return {
    name: seed.name,
    listTree: async () => ok(entriesIn(undefined, folders())),
    readNote: async (path) => {
      const file = files.get(path);
      if (file === undefined) return err(new FileNotFound(path));
      return match(textIn(file.content), {
        Ok: ({ value: text }) => ok({ text, version: file.version }),
        Err: () => err(new NotUtf8(path)),
      });
    },
    readBytes: async (path) => {
      const file = files.get(path);
      return file === undefined ? err(new FileNotFound(path)) : ok(bytesOf(file.content));
    },
    writeNote: async (path, text, expected) => {
      if (writesFail) return writesFailNow();
      changeIfAsked(path);
      const file = files.get(path);
      if (file === undefined) return err(new FileNotFound(path));
      if (!sameVersion(file.version, expected)) return err(new ChangedOutside(path));
      return ok(store(path, text));
    },
    createNote: async (path, text) => {
      if (writesFail) return writesFailNow();
      if (files.has(path) || folders().has(path)) return err(new AlreadyExists(path));
      // Missing folders come with the file; a file where a folder should be is in the way.
      if (parentsOf(path).some((folder) => files.has(folder))) return err(new FileNotFound(path));
      return ok(store(path, text));
    },
    createFile: async (path, bytes) => {
      if (writesFail) return writesFailNow();
      if (files.has(path) || folders().has(path)) return err(new AlreadyExists(path));
      if (parentsOf(path).some((folder) => files.has(folder))) return err(new FileNotFound(path));
      return ok(store(path, bytes));
    },
    readVersion: async (path) => {
      const file = files.get(path);
      return file === undefined ? err(new FileNotFound(path)) : ok(file.version);
    },
    moveFile: async (from, to, expected) => {
      if (writesFail) return writesFailNow();
      changeIfAsked(from);
      const file = files.get(from);
      if (file === undefined) return err(new FileNotFound(from));
      if (!sameVersion(file.version, expected)) return err(new ChangedOutside(from));
      if (files.has(to) || folders().has(to)) return err(new AlreadyExists(to));
      if (parentsOf(to).some((folder) => files.has(folder))) return err(new FileNotFound(to));
      files.delete(from);
      // A move keeps the file's version and modification time, as a real one does.
      files.set(to, file);
      // The folders it was in stay, empty or not, as real ones do.
      const left = folderOf(from);
      if (left !== undefined) keep(left);
      return ok(undefined);
    },
    createFolder: async (path) => {
      if (writesFail) return writesFailNow();
      if (files.has(path) || folders().has(path)) return err(new AlreadyExists(path));
      if (parentsOf(path).some((folder) => files.has(folder))) return err(new FileNotFound(path));
      keep(path);
      return ok(undefined);
    },
    removeEmptyFolder: async (path) => {
      if (writesFail) return writesFailNow();
      const all = folders();
      if (!all.has(path)) return err(new FileNotFound(path));
      const inside = (entry: string) => entry.startsWith(`${path}/`);
      if ([...files.keys(), ...all].some(inside)) return err(new FolderNotEmpty(path));
      kept.delete(path);
      return ok(undefined);
    },
    textOf: (path) => {
      const file = files.get(path);
      if (file === undefined) return undefined;
      return match(textIn(file.content), { Ok: ({ value }) => value, Err: () => undefined });
    },
    sizeOf: (path) => {
      const file = files.get(path);
      return file === undefined ? undefined : bytesOf(file.content).length;
    },
    versionOf: (path) => files.get(path)?.version,
    writeOutside: (path, content, modified) => {
      store(path, content, modified?.getTime());
    },
    deleteOutside: (path) => {
      if (!files.delete(path)) panic(`"${path}" is not a file in this memory vault`);
    },
    failWrites: (fail) => {
      writesFail = fail;
    },
    changeBeforeNextWrite: (path, content) => {
      changes.set(path, content);
    },
  };
};
