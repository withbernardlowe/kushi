// The hash cache of a Local Copy (本機副本): each file's content hash with
// the size and modification time it had when hashed, kept in the folder's
// `.kushi/local/`. Listing the folder reads a file again only when its size
// or modification time changed. The CLI and the app read and write the same
// file in the same format, so neither hashes everything again when the
// other has just done so.
import { isRecord } from "../lib/record/index.ts";
import { tryCatch } from "../lib/result/index.ts";
import { LOCAL_STATE_FOLDER } from "./excluded-paths.ts";
import type { ContentHash } from "./protocol.ts";

/** The hash cache's file, from the folder's root. */
export const LOCAL_HASH_CACHE_PATH = `${LOCAL_STATE_FOLDER}/hashes.json`;

/** What a file was when it was hashed. `modified` is in whole milliseconds since the epoch. */
export type HashCacheEntry = {
  readonly hash: ContentHash;
  readonly size: number;
  readonly modified: number;
};

/** Entries by path (NFC), as listed. */
export type HashCache = ReadonlyMap<string, HashCacheEntry>;

/**
 * A modification time in the cache's unit: whole milliseconds. Node gives
 * fractions, the browser does not; both round down, so they agree.
 */
export const cacheTime = (modifiedMs: number): number => Math.floor(modifiedMs);

/** The hash `cache` remembers for a file of this size and time; undefined when it must be read. */
export const cachedHash = (
  cache: HashCache,
  path: string,
  size: number,
  modified: number,
): ContentHash | undefined => {
  const entry = cache.get(path);
  return entry !== undefined && entry.size === size && entry.modified === modified
    ? entry.hash
    : undefined;
};

/** The cache as the file holds it: JSON, paths in order, ending in a newline. */
export const hashCacheText = (cache: HashCache): string => {
  const files = Object.fromEntries([...cache].toSorted(([a], [b]) => (a < b ? -1 : 1)));
  return `${JSON.stringify({ files })}\n`;
};

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

/** The cache in `text`; empty when it is not one (missing, torn, or from elsewhere). */
export const parseHashCache = (text: string | undefined): HashCache => {
  if (text === undefined) return new Map();
  const parsed = tryCatch(
    (): unknown => JSON.parse(text),
    () => undefined,
  );
  const value = parsed._tag === "Ok" ? parsed.value : undefined;
  const files = isRecord(value) ? value["files"] : undefined;
  if (!isRecord(files)) return new Map();
  return new Map(
    Object.entries(files).flatMap(([path, entry]): [string, HashCacheEntry][] => {
      if (!isRecord(entry)) return [];
      const { hash, size, modified } = {
        hash: entry["hash"],
        size: entry["size"],
        modified: entry["modified"],
      };
      return typeof hash === "string" && isCount(size) && isCount(modified)
        ? [[path, { hash, size, modified }]]
        : [];
    }),
  );
};

/** Whether two caches hold the same entries, so there is nothing to write. */
export const sameHashCache = (a: HashCache, b: HashCache): boolean =>
  a.size === b.size &&
  [...a].every(([path, entry]) => {
    const other = b.get(path);
    return (
      other !== undefined &&
      other.hash === entry.hash &&
      other.size === entry.size &&
      other.modified === entry.modified
    );
  });
