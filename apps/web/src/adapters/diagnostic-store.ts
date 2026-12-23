// What the Diagnostic Log (診斷紀錄) keeps in the browser, in IndexedDB: the
// events recorded and not sent yet, or for seven days where they are never
// sent, and the key for path tokens (路徑代號) of each vault. Every tab
// shares it.
import { isRecord } from "@kushi/core/lib/record/index.ts";
import {
  BUFFER_BYTES,
  bytesOf,
  EVENT_AGE_MS,
  type EventBuffer,
  isMarker,
  type KeptEvent,
  overCapacity,
  parseDiagnosticEvent,
  parsePathKey,
  type PathKey,
  type VaultPlace,
} from "@kushi/core/sync/diagnostics/index.ts";
import { inDatabase, settled } from "./indexed-db.ts";

/** Storage the browser refuses keeps nothing and gives nothing; none of these ever rejects. */
export type DiagnosticStore = {
  readonly events: EventBuffer;
  /** The key of the vault at `place`, when this device has it: offline too. */
  readonly readKey: (place: VaultPlace) => Promise<PathKey | undefined>;
  readonly writeKey: (place: VaultPlace, key: PathKey) => Promise<void>;
  /** The key of the vault at `place`, which `key` becomes when there is none yet, for every tab. */
  readonly keepKey: (place: VaultPlace, key: PathKey) => Promise<PathKey | undefined>;
};

const EVENTS = "events";
const KEYS = "keys";
/** Under `BYTES`: how many bytes all the events are together. */
const TOTALS = "totals";
const BYTES = "bytes";
/** The event store's index of when each happened. */
const BY_TIME = "byTime";

/** An event as the store holds it; `server` is empty for one that stays on this device. */
type Row = {
  readonly server: string;
  readonly at: number;
  readonly id: string;
  readonly bytes: number;
  readonly event: unknown;
};

const rowOf = ({ event, server = "" }: KeptEvent): Row => ({
  server,
  at: event.at,
  id: event.id,
  bytes: bytesOf(event),
  event,
});

type RowKey = Pick<Row, "server" | "at" | "id">;
const keyOf = ({ server, at, id }: RowKey): [string, number, string] => [server, at, id];

/** Only Kushi writes here; what is not a row is left out. */
const parseRow = (value: unknown): Row | undefined => {
  if (!isRecord(value)) return undefined;
  const { server, at, id, bytes, event } = value;
  return typeof server === "string" &&
    typeof at === "number" &&
    typeof id === "string" &&
    typeof bytes === "number"
    ? { server, at, id, bytes, event }
    : undefined;
};

const placeKey = ({ server = "", vault = "" }: VaultPlace): [string, string] => [server, vault];

export const indexedDbDiagnosticStore = ({
  database = "kushi-diagnostics",
  now = Date.now,
  bytes: limit = BUFFER_BYTES,
}: {
  readonly database?: string;
  /** The time of day, in milliseconds. */
  readonly now?: () => number;
  /** The most the events take, in bytes. */
  readonly bytes?: number;
} = {}): DiagnosticStore => {
  const run = inDatabase(database, 1, (db) => {
    db.createObjectStore(EVENTS, { keyPath: ["server", "at", "id"] }).createIndex(BY_TIME, "at");
    db.createObjectStore(TOTALS);
    db.createObjectStore(KEYS);
  });
  const oldest = () => now() - EVENT_AGE_MS;

  /** Deletes `rows`, and gives how many bytes that frees. */
  const drop = (store: IDBObjectStore, rows: readonly Row[]): number => {
    for (const row of rows) store.delete(keyOf(row));
    return rows.reduce((sum, { bytes }) => sum + bytes, 0);
  };
  const rowsIn = async (source: IDBObjectStore | IDBIndex, range?: IDBKeyRange): Promise<Row[]> => {
    const values: unknown[] = await settled(source.getAll(range));
    return values.flatMap((value) => parseRow(value) ?? []);
  };
  const totalIn = async (transaction: IDBTransaction): Promise<number> => {
    const total: unknown = await settled(transaction.objectStore(TOTALS).get(BYTES));
    return typeof total === "number" ? total : 0;
  };

  const events: EventBuffer = {
    add: (kept) =>
      run(
        [EVENTS, TOTALS],
        "readwrite",
        async (transaction) => {
          const store = transaction.objectStore(EVENTS);
          let total = await totalIn(transaction);
          for (const row of kept.map(rowOf)) {
            store.put(row);
            total += row.bytes;
          }
          const expired = IDBKeyRange.upperBound(oldest(), true);
          total -= drop(store, await rowsIn(store.index(BY_TIME), expired));
          // Reading all of them happens only once in a while: it leaves room.
          if (total > limit) {
            const rows = (await rowsIn(store)).map((row) => ({
              ...row,
              marker: isMarker(row.event),
            }));
            total = rows.reduce((sum, { bytes }) => sum + bytes, 0);
            total -= drop(store, overCapacity(rows, limit));
          }
          transaction.objectStore(TOTALS).put(total, BYTES);
          return true;
        },
        false,
      ),
    read: (server = "", most, after) =>
      run(
        [EVENTS],
        "readonly",
        async (transaction) => {
          // An array sorts after every string and number, so it ends the range.
          const from =
            after === undefined || after.at < oldest()
              ? [server, oldest()]
              : keyOf({ server, at: after.at, id: after.id });
          const range = IDBKeyRange.bound(from, [server, []], after !== undefined);
          const values: unknown[] = await settled(
            transaction.objectStore(EVENTS).getAll(range, most),
          );
          return values.flatMap(
            (value) =>
              // Of a kind an older Kushi does not know, it stays until it is too old.
              parseDiagnosticEvent(parseRow(value)?.event) ?? [],
          );
        },
        [],
      ),
    remove: (kept) =>
      run(
        [EVENTS, TOTALS],
        "readwrite",
        async (transaction) => {
          const store = transaction.objectStore(EVENTS);
          const total = await totalIn(transaction);
          const found = await Promise.all(
            kept.map(async ({ event, server = "" }): Promise<unknown> =>
              settled(store.get(keyOf({ server, at: event.at, id: event.id }))),
            ),
          );
          const freed = drop(
            store,
            found.flatMap((value) => parseRow(value) ?? []),
          );
          transaction.objectStore(TOTALS).put(total - freed, BYTES);
        },
        undefined,
      ),
  };

  return {
    events,
    readKey: (place) =>
      run(
        [KEYS],
        "readonly",
        async (transaction) =>
          parsePathKey(await settled<unknown>(transaction.objectStore(KEYS).get(placeKey(place)))),
        undefined,
      ),
    writeKey: (place, key) =>
      run(
        [KEYS],
        "readwrite",
        async (transaction) => {
          transaction.objectStore(KEYS).put(key, placeKey(place));
        },
        undefined,
      ),
    keepKey: (place, key) =>
      run(
        [KEYS],
        "readwrite",
        async (transaction) => {
          const store = transaction.objectStore(KEYS);
          const kept = parsePathKey(await settled<unknown>(store.get(placeKey(place))));
          if (kept !== undefined) return kept;
          store.put(key, placeKey(place));
          return key;
        },
        undefined,
      ),
  };
};
