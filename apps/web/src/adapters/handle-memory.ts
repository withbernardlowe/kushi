import { type AsyncResult, fromPromise, gen } from "@kushi/core/lib/result/index.ts";

/** The browser's storage would not keep or give back the folder. */
export class MemoryFailed {
  readonly _tag = "MemoryFailed";
  constructor(readonly cause: unknown) {}
}

/** Where local mode keeps the folder opened last, from one visit to the next. */
export interface HandleMemory {
  /** The folder remembered, or undefined when there is none. */
  readonly recall: () => AsyncResult<FileSystemDirectoryHandle | undefined, MemoryFailed>;
  /** Remembers `handle` in place of any folder remembered before. */
  readonly remember: (handle: FileSystemDirectoryHandle) => AsyncResult<void, MemoryFailed>;
}

const STORE = "vault";
/** The one key the store has: only the last folder is remembered. */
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

/**
 * Remembers the folder in IndexedDB, which can hold a directory handle
 * (structured clone); the handle keeps the folder, not its permission.
 */
export const indexedDbHandleMemory = (database = "kushi"): HandleMemory => ({
  recall: () =>
    gen(async function* () {
      const db = yield* await openDatabase(database);
      const value = yield* await fromPromise(
        () => settled<unknown>(db.transaction(STORE).objectStore(STORE).get(LAST)),
        (cause) => new MemoryFailed(cause),
      );
      db.close();
      // Anything else under the key is not a folder Kushi kept: as if none was.
      return value instanceof FileSystemDirectoryHandle ? value : undefined;
    }),
  remember: (handle) =>
    gen(async function* () {
      const db = yield* await openDatabase(database);
      yield* await fromPromise(
        () => {
          const transaction = db.transaction(STORE, "readwrite");
          transaction.objectStore(STORE).put(handle, LAST);
          return done(transaction);
        },
        (cause) => new MemoryFailed(cause),
      );
      db.close();
      return undefined;
    }),
});
