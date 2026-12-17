import { isRecord } from "@kushi/core/lib/record/index.ts";
import { type AsyncResult, fromPromise, gen, ok } from "@kushi/core/lib/result/index.ts";

/** The browser's storage would not keep or give back the folder. */
export class MemoryFailed {
  readonly _tag = "MemoryFailed";
  constructor(readonly cause: unknown) {}
}

/** A folder local mode remembers, under an id of its own that stays the same. */
export type RememberedFolder = {
  readonly id: string;
  readonly handle: FileSystemDirectoryHandle;
};

/** Every folder remembered, in the order first opened, and the id of the one opened last. */
export type Remembered = {
  readonly folders: readonly RememberedFolder[];
  readonly last: string | undefined;
};

/** Where local mode keeps the folders opened, from one visit to the next. */
export interface HandleMemory {
  /** The folders remembered; none when there are none. */
  readonly recall: () => AsyncResult<Remembered, MemoryFailed>;
  /**
   * Remembers `handle` as the folder opened last, and gives its id. A folder
   * remembered before keeps its id and its place.
   */
  readonly remember: (handle: FileSystemDirectoryHandle) => AsyncResult<string, MemoryFailed>;
  /** Forgets the folder `id`: it was deleted or moved. */
  readonly forget: (id: string) => AsyncResult<void, MemoryFailed>;
}

/** `remembered` with `handle` remembered as the folder opened last. */
const withLast = async (
  remembered: Remembered,
  handle: FileSystemDirectoryHandle,
): Promise<Remembered> => {
  for (const folder of remembered.folders) {
    if (await folder.handle.isSameEntry(handle)) return { ...remembered, last: folder.id };
  }
  const id = crypto.randomUUID();
  return { folders: [...remembered.folders, { id, handle }], last: id };
};

const without = (remembered: Remembered, id: string): Remembered => ({
  folders: remembered.folders.filter((folder) => folder.id !== id),
  last: remembered.last === id ? undefined : remembered.last,
});

const NOTHING: Remembered = { folders: [], last: undefined };

/** Remembers in a variable, for one visit: for tests, and wherever nothing is kept. */
export const inMemoryHandleMemory = (): HandleMemory => {
  let remembered = NOTHING;
  return {
    recall: async () => ok(remembered),
    remember: async (handle) => {
      remembered = await withLast(remembered, handle);
      return ok(remembered.last ?? "");
    },
    forget: async (id) => {
      remembered = without(remembered, id);
      return ok(undefined);
    },
  };
};

const STORE = "vault";
const FOLDERS = "folders";
/**
 * The id of the folder opened last. An older Kushi remembered one folder
 * only, its handle under this key; it is recalled as a folder of that id.
 */
const LAST = "last";

const settled = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });

const done = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve());
    transaction.addEventListener("error", () => reject(transaction.error));
    transaction.addEventListener("abort", () => reject(transaction.error));
  });

const openDatabase = (name: string): AsyncResult<IDBDatabase, MemoryFailed> =>
  fromPromise(
    () => {
      const request = indexedDB.open(name, 1);
      request.addEventListener("upgradeneeded", () => request.result.createObjectStore(STORE));
      return settled(request);
    },
    (cause) => new MemoryFailed(cause),
  );

/** What was stored, as folders; anything else under the keys is as if nothing was. */
const parseRemembered = (folders: unknown, last: unknown): Remembered => {
  if (last instanceof FileSystemDirectoryHandle && folders === undefined) {
    return { folders: [{ id: LAST, handle: last }], last: LAST };
  }
  const parsed = Array.isArray(folders)
    ? folders.flatMap((folder: unknown) =>
        isRecord(folder) &&
        typeof folder["id"] === "string" &&
        folder["handle"] instanceof FileSystemDirectoryHandle
          ? [{ id: folder["id"], handle: folder["handle"] }]
          : [],
      )
    : [];
  return {
    folders: parsed,
    last:
      parsed.some((folder) => folder.id === last) && typeof last === "string" ? last : undefined,
  };
};

/**
 * Remembers the folders in IndexedDB, which can hold a directory handle
 * (structured clone); a handle keeps the folder, not its permission.
 */
export const indexedDbHandleMemory = (database = "kushi"): HandleMemory => {
  const read = (db: IDBDatabase) =>
    fromPromise(
      async () => {
        const store = db.transaction(STORE).objectStore(STORE);
        const [folders, last] = await Promise.all([
          settled<unknown>(store.get(FOLDERS)),
          settled<unknown>(store.get(LAST)),
        ]);
        return parseRemembered(folders, last);
      },
      (cause) => new MemoryFailed(cause),
    );

  const write = (db: IDBDatabase, remembered: Remembered) =>
    fromPromise(
      () => {
        const transaction = db.transaction(STORE, "readwrite");
        const store = transaction.objectStore(STORE);
        store.put(remembered.folders, FOLDERS);
        if (remembered.last === undefined) store.delete(LAST);
        else store.put(remembered.last, LAST);
        return done(transaction);
      },
      (cause) => new MemoryFailed(cause),
    );

  /** Reads what is remembered, changes it with `change`, and writes it back. */
  const update = (change: (remembered: Remembered) => Promise<Remembered>) =>
    gen(async function* () {
      const db = yield* await openDatabase(database);
      const changed = await change(yield* await read(db));
      yield* await write(db, changed);
      db.close();
      return changed;
    });

  return {
    recall: () =>
      gen(async function* () {
        const db = yield* await openDatabase(database);
        const remembered = yield* await read(db);
        db.close();
        return remembered;
      }),
    remember: (handle) =>
      gen(async function* () {
        const remembered = yield* await update((before) => withLast(before, handle));
        return remembered.last ?? "";
      }),
    forget: (id) =>
      gen(async function* () {
        yield* await update(async (before) => without(before, id));
        return undefined;
      }),
  };
};
