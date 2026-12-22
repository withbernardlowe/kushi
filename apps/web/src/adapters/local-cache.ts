// The local cache (本機快取) of a vault on a Kushi server: its file list, the
// notes downloaded so far, and the changes not yet sent (待送清單), kept in
// the browser so the vault opens and can be written offline. It is never
// the only copy: the server holds everything but the changes waiting, and
// a cache the browser cleared is built again from the server. Beside them,
// what the pending list reported (回報) to the activity log, and the
// reports not sent yet.
import { type NotePath, parseNotePath } from "@kushi/core/core/vault/index.ts";
import { parseListEntry } from "@kushi/core/sync/http-server-vault.ts";
import { fromPromise, match } from "@kushi/core/lib/result/index.ts";
import {
  type ContentHash,
  type Cursor,
  type ListEntry,
  type ReportState,
  NO_REPORT_STATE,
  type ServerVersion,
} from "@kushi/core/sync/index.ts";
import { parseReportState } from "@kushi/core/sync/reports.ts";
import { isRecord } from "@kushi/core/lib/record/index.ts";

/** A note as last downloaded or sent: its text, and the server's version of it. */
export type CachedNote = {
  readonly path: NotePath;
  readonly text: string;
  readonly version: ServerVersion;
  readonly hash: ContentHash;
};

/** The file list as the server last gave it, and the cursor to follow changes from. */
export type CachedListing = {
  readonly entries: readonly ListEntry[];
  readonly cursor: Cursor;
};

/**
 * A change made while the server could not be reached, waiting to be sent
 * (待送清單): a write based on a version, a create only where nothing is, a
 * file deleted into the server's trash (垃圾桶), or a folder made or removed.
 * `token` is the version Kushi was given for it, and `modifiedAt` when it was
 * made (ms); one kept by an older Kushi has none. A deletion's `base` is the
 * server's version it was made on, or, while a write or create of the file
 * waits before it, that change's `token`.
 */
export type PendingChange =
  | {
      readonly type: "write";
      readonly path: NotePath;
      readonly text: string;
      readonly base: ServerVersion;
      readonly token: string;
      readonly modifiedAt?: number;
    }
  | {
      readonly type: "create";
      readonly path: NotePath;
      readonly text: string;
      readonly token: string;
      readonly modifiedAt?: number;
      /** The note is a conflict copy (衝突副本) of the note at this path. */
      readonly conflictOf?: NotePath;
    }
  | { readonly type: "delete"; readonly path: NotePath; readonly base: string }
  | { readonly type: "createFolder"; readonly path: NotePath }
  | { readonly type: "removeFolder"; readonly path: NotePath };

/**
 * One vault's local cache. Storage the browser refuses (site data blocked,
 * quota full, cleared meanwhile) reads as nothing cached and keeps nothing:
 * the vault then works from the server alone, as it would the first time.
 */
export interface LocalCache {
  readonly readListing: () => Promise<CachedListing | undefined>;
  readonly writeListing: (listing: CachedListing) => Promise<void>;
  readonly readNote: (path: NotePath) => Promise<CachedNote | undefined>;
  /** Every note cached, without its text: what a batch read can skip. */
  readonly noteVersions: () => Promise<ReadonlyMap<NotePath, ServerVersion>>;
  readonly writeNotes: (notes: readonly CachedNote[]) => Promise<void>;
  readonly readPending: () => Promise<readonly PendingChange[]>;
  readonly writePending: (pending: readonly PendingChange[]) => Promise<void>;
  /**
   * The changes waiting that were reported (回報) as not synced, and the
   * reports not sent yet: kept so that a page loaded again reports nothing twice.
   */
  readonly readReports: () => Promise<ReportState>;
  readonly writeReports: (reports: ReportState) => Promise<void>;
}

/** A cache kept in memory only: for tests, and where nothing is to outlive the page. */
export const memoryCache = (): LocalCache => {
  let listing: CachedListing | undefined;
  const notes = new Map<NotePath, CachedNote>();
  let pending: readonly PendingChange[] = [];
  let reports = NO_REPORT_STATE;
  return {
    readListing: async () => listing,
    writeListing: async (value) => {
      listing = value;
    },
    readNote: async (path) => notes.get(path),
    noteVersions: async () => new Map([...notes].map(([path, note]) => [path, note.version])),
    writeNotes: async (values) => {
      for (const note of values) notes.set(note.path, note);
    },
    readPending: async () => pending,
    writePending: async (value) => {
      pending = value;
    },
    readReports: async () => reports,
    writeReports: async (value) => {
      reports = value;
    },
  };
};

const LISTINGS = "listings";
const NOTES = "notes";
const PENDING = "pending";
const REPORTS = "reports";
/** The note store's index of its vault, to list one vault's notes. */
const BY_VAULT = "byVault";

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

/** The browser refused the cache: it is used as if empty. */
class CacheUnavailable {
  readonly _tag = "CacheUnavailable";
  constructor(readonly cause: unknown) {}
}

const openDatabase = (name: string): Promise<IDBDatabase> => {
  const request = indexedDB.open(name, 2);
  request.addEventListener("upgradeneeded", (event) => {
    const db = request.result;
    if (event.oldVersion < 1) {
      db.createObjectStore(LISTINGS);
      db.createObjectStore(PENDING);
      db.createObjectStore(NOTES, { keyPath: ["vault", "path"] }).createIndex(BY_VAULT, "vault");
    }
    if (event.oldVersion < 2) db.createObjectStore(REPORTS);
  });
  return settled(request);
};

const pathOf = (value: unknown): NotePath | undefined => {
  if (typeof value !== "string") return undefined;
  const parsed = parseNotePath(value);
  return parsed._tag === "Ok" ? parsed.value : undefined;
};

const stringOf = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/** Every item `parse` makes of, or undefined when one is not what it should be. */
const parseAll = <T>(value: unknown, parse: (item: unknown) => T | undefined): T[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const items: T[] = [];
  for (const item of value) {
    const parsed = parse(item);
    if (parsed === undefined) return undefined;
    items.push(parsed);
  }
  return items;
};

const parsePendingChange = (value: unknown): PendingChange | undefined => {
  if (!isRecord(value)) return undefined;
  const path = pathOf(value["path"]);
  if (path === undefined) return undefined;
  const text = stringOf(value["text"]);
  const token = stringOf(value["token"]);
  const at = value["modifiedAt"];
  const modified = typeof at === "number" ? { modifiedAt: at } : {};
  switch (value["type"]) {
    case "write": {
      const base = stringOf(value["base"]);
      return text === undefined || token === undefined || base === undefined
        ? undefined
        : { type: "write", path, text, base, token, ...modified };
    }
    case "create": {
      if (text === undefined || token === undefined) return undefined;
      const conflictOf = pathOf(value["conflictOf"]);
      return conflictOf === undefined
        ? { type: "create", path, text, token, ...modified }
        : { type: "create", path, text, token, ...modified, conflictOf };
    }
    case "delete": {
      const base = stringOf(value["base"]);
      return base === undefined ? undefined : { type: "delete", path, base };
    }
    case "createFolder":
    case "removeFolder":
      return { type: value["type"], path };
    default:
      return undefined;
  }
};

/**
 * The cache of the vault `vault` in the IndexedDB database `database`,
 * which holds the caches of every vault this browser opened on a server.
 */
export const indexedDbCache = (database: string, vault: string): LocalCache => {
  let opened: Promise<IDBDatabase> | undefined;
  const db = () => {
    opened ??= openDatabase(database).then((value) => {
      // Another tab deleting or upgrading the database: let it, and open again next time.
      value.addEventListener("versionchange", () => {
        value.close();
        opened = undefined;
      });
      return value;
    });
    return opened;
  };

  /** Runs `use` on the stores; `fallback` when the browser refuses. */
  const run = async <T>(
    stores: readonly string[],
    mode: IDBTransactionMode,
    use: (transaction: IDBTransaction) => Promise<T>,
    fallback: T,
  ): Promise<T> =>
    match(
      await fromPromise(
        async () => {
          const transaction = (await db()).transaction(stores, mode);
          const [value] = await Promise.all([use(transaction), done(transaction)]);
          return value;
        },
        (cause) => new CacheUnavailable(cause),
      ),
      {
        Ok: ({ value }) => value,
        Err: () => {
          opened = undefined;
          return fallback;
        },
      },
    );

  return {
    readListing: () =>
      run(
        [LISTINGS],
        "readonly",
        async (transaction) => {
          const value: unknown = await settled(transaction.objectStore(LISTINGS).get(vault));
          // Only Kushi writes here; anything else is not a listing it can use.
          if (!isRecord(value)) return undefined;
          const entries = parseAll(value["entries"], parseListEntry);
          const cursor = stringOf(value["cursor"]);
          return entries === undefined || cursor === undefined ? undefined : { entries, cursor };
        },
        undefined,
      ),
    writeListing: (listing) =>
      run(
        [LISTINGS],
        "readwrite",
        async (transaction) => {
          transaction.objectStore(LISTINGS).put(listing, vault);
        },
        undefined,
      ),
    readNote: (path) =>
      run(
        [NOTES],
        "readonly",
        async (transaction) => {
          const value: unknown = await settled(transaction.objectStore(NOTES).get([vault, path]));
          if (!isRecord(value)) return undefined;
          const { text, version, hash } = value;
          return typeof text === "string" && typeof version === "string" && typeof hash === "string"
            ? { path, text, version, hash }
            : undefined;
        },
        undefined,
      ),
    noteVersions: () =>
      run(
        [NOTES],
        "readonly",
        async (transaction) => {
          const versions = new Map<NotePath, ServerVersion>();
          const index = transaction.objectStore(NOTES).index(BY_VAULT);
          const values: unknown[] = await settled(index.getAll(vault));
          for (const value of values) {
            if (!isRecord(value)) continue;
            const path = pathOf(value["path"]);
            const version = stringOf(value["version"]);
            if (path !== undefined && version !== undefined) versions.set(path, version);
          }
          return versions;
        },
        new Map(),
      ),
    writeNotes: (notes) =>
      run(
        [NOTES],
        "readwrite",
        async (transaction) => {
          const store = transaction.objectStore(NOTES);
          for (const note of notes) store.put({ ...note, vault });
        },
        undefined,
      ),
    readPending: () =>
      run(
        [PENDING],
        "readonly",
        async (transaction) => {
          const value: unknown = await settled(transaction.objectStore(PENDING).get(vault));
          return parseAll(value, parsePendingChange) ?? [];
        },
        [],
      ),
    writePending: (pending) =>
      run(
        [PENDING],
        "readwrite",
        async (transaction) => {
          transaction.objectStore(PENDING).put(pending, vault);
        },
        undefined,
      ),
    readReports: () =>
      run(
        [REPORTS],
        "readonly",
        async (transaction) =>
          parseReportState(await settled(transaction.objectStore(REPORTS).get(vault))),
        NO_REPORT_STATE,
      ),
    writeReports: (reports) =>
      run(
        [REPORTS],
        "readwrite",
        async (transaction) => {
          transaction.objectStore(REPORTS).put(reports, vault);
        },
        undefined,
      ),
  };
};
