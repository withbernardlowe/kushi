// The local cache (本機快取) of a vault on a Kushi server: its file list, the
// notes downloaded so far, and the changes not yet sent (待送清單), kept in
// the browser so the vault opens and can be written offline. It is never
// the only copy: the server holds everything but the changes waiting, and
// a cache the browser cleared is built again from the server. Beside them,
// what the pending list reported (回報) to the activity log, and the
// reports not sent yet. The tabs of one browser share the cache: the pending
// list and the reports are changed by reading and writing them in one
// transaction, so no tab writes over what another did.
import { type NotePath, parseNotePath } from "@kushi/core/core/vault/index.ts";
import { parseListEntry } from "@kushi/core/sync/http-server-vault.ts";
import {
  type ContentHash,
  type Cursor,
  type ListEntry,
  type ReportState,
  NO_REPORT_STATE,
  type ServerVersion,
} from "@kushi/core/sync/index.ts";
import { parseReportState } from "@kushi/core/sync/reports.ts";
import type { Written } from "@kushi/core/sync/protocol.ts";
import { isRecord } from "@kushi/core/lib/record/index.ts";
import { inDatabase, settled } from "./indexed-db.ts";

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
 * waits before it, that change's `token`. `id` stays the same when a note
 * waiting is written again, so what was sent is told from what came since;
 * `tried` are the hashes of the texts sent for it, each kept before it goes:
 * the server may have taken one whose answer never came.
 */
export type PendingChange = { readonly id: string } & (
  | (WaitingText & { readonly type: "write"; readonly base: ServerVersion })
  | (WaitingText & {
      readonly type: "create";
      /** The note is a conflict copy (衝突副本) of the note at this path. */
      readonly conflictOf?: NotePath;
    })
  | { readonly type: "delete"; readonly path: NotePath; readonly base: string }
  | { readonly type: "createFolder"; readonly path: NotePath }
  | { readonly type: "removeFolder"; readonly path: NotePath }
);

/** What a write and a create waiting share. */
type WaitingText = {
  readonly path: NotePath;
  readonly text: string;
  readonly token: string;
  readonly modifiedAt?: number;
  readonly tried?: readonly ContentHash[];
};

/**
 * A note sent from the pending list: the version Kushi was given for it
 * offline, and what the server made of it. `relinked` when its links were
 * rewritten for a rename as it was sent (衝突時重做改寫連結), or another
 * device's changes were merged into it (the tasks file), so a tab holding the
 * offline version does not have the text the server has.
 */
export type SentNote = Written & { readonly token: string; readonly relinked?: true };

/** The pending list (待送清單), and the last note sent from it at each path. */
export type PendingList = {
  /** The changes not yet sent, oldest first. */
  readonly changes: readonly PendingChange[];
  /**
   * A tab may still hold a note at the version it was given offline: this
   * tells the server's version it became, whichever tab sent it.
   */
  readonly sentAs: ReadonlyMap<NotePath, SentNote>;
};

/** Nothing waiting, and nothing sent. */
export const NOTHING_PENDING: PendingList = { changes: [], sentAs: new Map() };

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
  /** The pending list as it is now; undefined when the browser refuses. */
  readonly readPending: () => Promise<PendingList | undefined>;
  /**
   * Changes the pending list, whichever tab changed it last, and gives it;
   * undefined when the browser refuses. The other tabs are told.
   */
  readonly updatePending: (
    change: (pending: PendingList) => PendingList,
  ) => Promise<PendingList | undefined>;
  /**
   * Calls `listener` each time another tab changed the pending list. A tab
   * asleep may miss it: read the list again when it matters.
   */
  readonly onPendingChanged: (listener: () => void) => void;
  /**
   * Runs `send` once no other tab sends this vault's pending list, and keeps
   * them from it meanwhile; tells `waiting` when another does now.
   */
  readonly whileSending: <T>(send: () => Promise<T>, waiting: () => void) => Promise<T>;
  /**
   * The changes waiting that were reported (回報) as not synced, and the
   * reports not sent yet: kept so that a page loaded again reports nothing
   * twice. Undefined when the browser refuses.
   */
  readonly readReports: () => Promise<ReportState | undefined>;
  /** Changes the reports, whichever tab changed them last, as `updatePending` does. */
  readonly updateReports: (
    change: (reports: ReportState) => ReportState,
  ) => Promise<ReportState | undefined>;
}

/**
 * A cache kept in memory only: for tests, and where nothing is to outlive
 * the page. One vault at a time uses it: it tells no other of changes.
 */
export const memoryCache = (): LocalCache => {
  let listing: CachedListing | undefined;
  const notes = new Map<NotePath, CachedNote>();
  let pending = NOTHING_PENDING;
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
    updatePending: async (change) => {
      pending = change(pending);
      return pending;
    },
    onPendingChanged: () => {},
    whileSending: (send) => send(),
    readReports: async () => reports,
    updateReports: async (change) => {
      reports = change(reports);
      return reports;
    },
  };
};

const LISTINGS = "listings";
const NOTES = "notes";
const PENDING = "pending";
const REPORTS = "reports";
/** The note store's index of its vault, to list one vault's notes. */
const BY_VAULT = "byVault";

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

/** What was sent from the list at each path, as `putPending` keeps it; what cannot be read is left out. */
const parseSentAs = (value: unknown): ReadonlyMap<NotePath, SentNote> => {
  const notes = new Map<NotePath, SentNote>();
  for (const item of Array.isArray(value) ? value : []) {
    if (!isRecord(item)) continue;
    const path = pathOf(item["path"]);
    const token = stringOf(item["token"]);
    const version = stringOf(item["version"]);
    const hash = stringOf(item["hash"]);
    if (path === undefined || token === undefined) continue;
    if (version === undefined || hash === undefined) continue;
    const at = item["modifiedAt"];
    notes.set(path, {
      token,
      version,
      hash,
      ...(typeof at === "number" ? { modifiedAt: at } : {}),
      ...(item["relinked"] === true ? { relinked: true } : {}),
    });
  }
  return notes;
};

/** The changes waiting; those kept by an older Kushi have no ID, and get one from where they stand. */
const parseChanges = (value: unknown): readonly PendingChange[] => {
  const items: readonly unknown[] = Array.isArray(value) ? value : [];
  const withIds = items.map((item, index) =>
    isRecord(item) && item["id"] === undefined ? { ...item, id: `older-${index}` } : item,
  );
  return parseAll(withIds, parsePendingChange) ?? [];
};

const parsePendingChange = (value: unknown): PendingChange | undefined => {
  if (!isRecord(value)) return undefined;
  const path = pathOf(value["path"]);
  const id = stringOf(value["id"]);
  if (path === undefined || id === undefined) return undefined;
  const text = stringOf(value["text"]);
  const token = stringOf(value["token"]);
  const at = value["modifiedAt"];
  const tried = parseAll(value["tried"], stringOf);
  const about = {
    ...(typeof at === "number" ? { modifiedAt: at } : {}),
    ...(tried === undefined ? {} : { tried }),
  };
  switch (value["type"]) {
    case "write": {
      const base = stringOf(value["base"]);
      return text === undefined || token === undefined || base === undefined
        ? undefined
        : { id, type: "write", path, text, base, token, ...about };
    }
    case "create": {
      if (text === undefined || token === undefined) return undefined;
      const conflictOf = pathOf(value["conflictOf"]);
      return conflictOf === undefined
        ? { id, type: "create", path, text, token, ...about }
        : { id, type: "create", path, text, token, ...about, conflictOf };
    }
    case "delete": {
      const base = stringOf(value["base"]);
      return base === undefined ? undefined : { id, type: "delete", path, base };
    }
    case "createFolder":
    case "removeFolder":
      return { id, type: value["type"], path };
    default:
      return undefined;
  }
};

/**
 * The cache of the vault `vault` in the IndexedDB database `database`,
 * which holds the caches of every vault this browser opened on a server.
 */
export const indexedDbCache = (database: string, vault: string): LocalCache => {
  /** Names the lock and the channel this vault's tabs share. */
  const sharedName = `kushi-pending ${database} ${vault}`;
  /** Opened when first used, so a cache only made, never opened, listens to nothing. */
  let opened: BroadcastChannel | undefined;
  const channel = () => (opened ??= new BroadcastChannel(sharedName));
  /**
   * Where what was sent is kept, beside the list: under a key of its own
   * rather than in a store of its own, so the database stays at the version
   * a tab still running an older Kushi can open.
   */
  const sentKey = [vault, "sent"];
  const pendingIn = async (store: IDBObjectStore): Promise<PendingList> => {
    const changes: unknown = await settled(store.get(vault));
    const sentAs: unknown = await settled(store.get(sentKey));
    return { changes: parseChanges(changes), sentAs: parseSentAs(sentAs) };
  };
  const run = inDatabase(database, 2, (db, oldVersion) => {
    if (oldVersion < 1) {
      db.createObjectStore(LISTINGS);
      db.createObjectStore(PENDING);
      db.createObjectStore(NOTES, { keyPath: ["vault", "path"] }).createIndex(BY_VAULT, "vault");
    }
    if (oldVersion < 2) db.createObjectStore(REPORTS);
  });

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
      run<PendingList | undefined>(
        [PENDING],
        "readonly",
        (transaction) => pendingIn(transaction.objectStore(PENDING)),
        undefined,
      ),
    updatePending: async (change) => {
      const updated = await run<{ next: PendingList; changed: boolean } | undefined>(
        [PENDING],
        "readwrite",
        async (transaction) => {
          const store = transaction.objectStore(PENDING);
          const before = await pendingIn(store);
          const next = change(before);
          if (next.changes !== before.changes) store.put(next.changes, vault);
          if (next.sentAs !== before.sentAs) {
            store.put(
              [...next.sentAs].map(([path, note]) => ({ path, ...note })),
              sentKey,
            );
          }
          return { next, changed: next !== before };
        },
        undefined,
      );
      if (updated?.changed === true) channel().postMessage("changed");
      return updated?.next;
    },
    onPendingChanged: (listener) => channel().addEventListener("message", () => listener()),
    whileSending: async (send, waiting) => {
      const now = await navigator.locks.request(sharedName, { ifAvailable: true }, async (lock) =>
        lock === null ? undefined : { sent: await send() },
      );
      if (now !== undefined) return now.sent;
      waiting();
      return navigator.locks.request(sharedName, send);
    },
    readReports: () =>
      run<ReportState | undefined>(
        [REPORTS],
        "readonly",
        async (transaction) =>
          parseReportState(await settled(transaction.objectStore(REPORTS).get(vault))),
        undefined,
      ),
    updateReports: (change) =>
      run<ReportState | undefined>(
        [REPORTS],
        "readwrite",
        async (transaction) => {
          const store = transaction.objectStore(REPORTS);
          const before = parseReportState(await settled(store.get(vault)));
          const next = change(before);
          if (next !== before) store.put(next, vault);
          return next;
        },
        undefined,
      ),
  };
};
