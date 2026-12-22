// IndexedDB for what the adapters keep in the browser: its events as
// promises, and a database opened when first used.
import { fromPromise, match } from "@kushi/core/lib/result/index.ts";

/** What `request` gives; rejects when it fails. */
export const settled = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });

/** Resolves once everything `transaction` did is kept; rejects when none of it is. */
export const done = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve());
    transaction.addEventListener("error", () => reject(transaction.error));
    transaction.addEventListener("abort", () => reject(transaction.error));
  });

/** The browser refused the database: it is used as if empty. */
class DatabaseUnavailable {
  readonly _tag = "DatabaseUnavailable";
  constructor(readonly cause: unknown) {}
}

/**
 * Runs `use` in one transaction on `stores` and gives what it gives, once
 * what it did is kept; `fallback` when the browser refuses.
 */
export type InDatabase = <T>(
  stores: readonly string[],
  mode: IDBTransactionMode,
  use: (transaction: IDBTransaction) => Promise<T>,
  fallback: T,
) => Promise<T>;

/**
 * The database `name` at `version`, which `upgrade` makes from `oldVersion`
 * (0 when there is none). It is opened when first used, and again once
 * another tab has deleted or upgraded it or the browser has refused.
 */
export const inDatabase = (
  name: string,
  version: number,
  upgrade: (database: IDBDatabase, oldVersion: number) => void,
): InDatabase => {
  let opened: Promise<IDBDatabase> | undefined;
  const open = async (): Promise<IDBDatabase> => {
    const request = indexedDB.open(name, version);
    request.addEventListener("upgradeneeded", (event) => {
      upgrade(request.result, event.oldVersion);
    });
    const database = await settled(request);
    // Another tab deleting or upgrading the database: let it, and open again next time.
    database.addEventListener("versionchange", () => {
      database.close();
      opened = undefined;
    });
    return database;
  };
  return async (stores, mode, use, fallback) =>
    match(
      await fromPromise(
        async () => {
          const transaction = (await (opened ??= open())).transaction(stores, mode);
          const [value] = await Promise.all([use(transaction), done(transaction)]);
          return value;
        },
        (cause) => new DatabaseUnavailable(cause),
      ),
      {
        Ok: ({ value }) => value,
        Err: () => {
          opened = undefined;
          return fallback;
        },
      },
    );
};
