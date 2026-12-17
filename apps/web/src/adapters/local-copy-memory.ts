// Where this device keeps its Local Copies (本機副本): the folder of each
// vault on each server, as a directory handle in IndexedDB (only a handle
// can bring the folder back on the next visit), and, as settings, its name
// and when it last synced, which a vault list can show without the handle.
import { type AsyncResult, fromPromise, gen, tryCatch } from "@kushi/core/lib/result/index.ts";
import { isRecord } from "@kushi/core/lib/record/index.ts";
import { MemoryFailed } from "./handle-memory.ts";
import type { SettingStore } from "./kushi-server-source.ts";

/** The folder each vault on each server syncs to on this device. */
export interface LocalCopyMemory {
  /** The folder `vault` on `server` syncs to; undefined when it syncs to none. */
  readonly recall: (
    server: string,
    vault: string,
  ) => AsyncResult<FileSystemDirectoryHandle | undefined, MemoryFailed>;
  readonly remember: (
    server: string,
    vault: string,
    folder: FileSystemDirectoryHandle,
  ) => AsyncResult<void, MemoryFailed>;
  /** Forgets the folder of `vault` on `server`: it no longer syncs (停止同步). */
  readonly forget: (server: string, vault: string) => AsyncResult<void, MemoryFailed>;
}

const STORE = "folders";
const keyOf = (server: string, vault: string) => `${server} ${vault}`;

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

/** Runs `change` on the store in a read-write transaction. */
const changeStore = (database: string, change: (store: IDBObjectStore) => void) =>
  gen(async function* () {
    const db = yield* await openDatabase(database);
    yield* await fromPromise(
      () => {
        const transaction = db.transaction(STORE, "readwrite");
        change(transaction.objectStore(STORE));
        return done(transaction);
      },
      (cause) => new MemoryFailed(cause),
    );
    db.close();
    return undefined;
  });

/** The folders in the IndexedDB database `database`, which can hold directory handles. */
export const indexedDbLocalCopyMemory = (database = "kushi-local-copies"): LocalCopyMemory => ({
  recall: (server, vault) =>
    gen(async function* () {
      const db = yield* await openDatabase(database);
      const value = yield* await fromPromise(
        () => settled<unknown>(db.transaction(STORE).objectStore(STORE).get(keyOf(server, vault))),
        (cause) => new MemoryFailed(cause),
      );
      db.close();
      return value instanceof FileSystemDirectoryHandle ? value : undefined;
    }),
  remember: (server, vault, folder) =>
    changeStore(database, (store) => store.put(folder, keyOf(server, vault))),
  forget: (server, vault) => changeStore(database, (store) => store.delete(keyOf(server, vault))),
});

/** What a vault list shows of a Local Copy: its folder's name, and when it last synced. */
export type LocalCopyRecord = {
  /** The folder's name; the browser gives no full path. */
  readonly folder: string;
  readonly syncedAt: Date | undefined;
};

const recordKey = (server: string, vault: string) => `kushi-local-copy ${server} ${vault}`;

/** The record of the Local Copy of `vault` on `server`; undefined when it has none. */
export const readLocalCopyRecord = (
  settings: SettingStore,
  server: string,
  vault: string,
): LocalCopyRecord | undefined => {
  const text = settings.read(recordKey(server, vault));
  if (text === undefined) return undefined;
  const parsed = tryCatch(
    (): unknown => JSON.parse(text),
    (cause) => new MemoryFailed(cause),
  );
  const value = parsed._tag === "Ok" ? parsed.value : undefined;
  if (!isRecord(value) || typeof value["folder"] !== "string") return undefined;
  const syncedAt = value["syncedAt"];
  return {
    folder: value["folder"],
    syncedAt: typeof syncedAt === "number" ? new Date(syncedAt) : undefined,
  };
};

/** Keeps `record` for `vault` on `server`; undefined drops it. */
export const writeLocalCopyRecord = (
  settings: SettingStore,
  server: string,
  vault: string,
  record: LocalCopyRecord | undefined,
): void =>
  settings.write(
    recordKey(server, vault),
    record === undefined
      ? undefined
      : JSON.stringify({ folder: record.folder, syncedAt: record.syncedAt?.getTime() }),
  );
