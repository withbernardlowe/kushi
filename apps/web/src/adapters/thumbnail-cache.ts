// The thumbnails (縮圖) this device keeps, so an image is downloaded or
// scaled down once and has its thumbnail offline. Each is kept by the hash
// of the image it was made from: images with the same content share one, and
// an image with new content has none until it is made. Never the only copy:
// what the browser clears is made again.
import { fromPromise, match } from "@kushi/core/lib/result/index.ts";
import { isRecord } from "@kushi/core/lib/record/index.ts";
import type { NotePath } from "@kushi/core/core/vault/index.ts";
import type { ContentHash } from "@kushi/core/sync/protocol.ts";
import { done, settled } from "./indexed-db.ts";

/** What is known of the thumbnail of one content: the thumbnail as a `data:` URL, or that it never has one. */
export type KeptThumbnail =
  | { readonly _tag: "Made"; readonly url: string }
  | { readonly _tag: "None" };

/** A file as a vault with no hashes of its own (a folder on this computer) tells it apart. */
export type FileAtVersion = {
  /** The vault's name. */
  readonly vault: string;
  readonly path: NotePath;
  /** The token of its version. */
  readonly version: string;
};

/**
 * Storage the browser refuses reads as nothing kept and keeps nothing: each
 * thumbnail is then made again when it is needed.
 */
export interface ThumbnailCache {
  readonly read: (hash: ContentHash) => Promise<KeptThumbnail | undefined>;
  readonly write: (hash: ContentHash, thumbnail: KeptThumbnail) => Promise<void>;
  /** The hash of `file`'s content, when it was read at that version before: it need not be read again. */
  readonly readHash: (file: FileAtVersion) => Promise<ContentHash | undefined>;
  /** Keeps the hash of `file`, in place of its older version's. */
  readonly writeHash: (file: FileAtVersion, hash: ContentHash) => Promise<void>;
}

const hashKeyOf = ({ vault, path }: FileAtVersion): [string, string] => [vault, path];

/** A cache kept in memory only: for tests, and where nothing is to outlive the page. */
export const memoryThumbnailCache = (): ThumbnailCache => {
  const thumbnails = new Map<ContentHash, KeptThumbnail>();
  const hashes = new Map<string, { readonly version: string; readonly hash: ContentHash }>();
  const keyOf = (file: FileAtVersion) => JSON.stringify(hashKeyOf(file));
  return {
    read: async (hash) => thumbnails.get(hash),
    write: async (hash, thumbnail) => {
      thumbnails.set(hash, thumbnail);
    },
    readHash: async (file) => {
      const kept = hashes.get(keyOf(file));
      return kept?.version === file.version ? kept.hash : undefined;
    },
    writeHash: async (file, hash) => {
      hashes.set(keyOf(file), { version: file.version, hash });
    },
  };
};

const THUMBNAILS = "thumbnails";
const HASHES = "hashes";

/** The browser refused the cache: it is used as if empty. */
class CacheUnavailable {
  readonly _tag = "CacheUnavailable";
  constructor(readonly cause: unknown) {}
}

const openDatabase = (name: string): Promise<IDBDatabase> => {
  const request = indexedDB.open(name, 1);
  request.addEventListener("upgradeneeded", () => {
    request.result.createObjectStore(THUMBNAILS);
    request.result.createObjectStore(HASHES);
  });
  return settled(request);
};

const parseThumbnail = (value: unknown): KeptThumbnail | undefined => {
  if (!isRecord(value)) return undefined;
  if (value["_tag"] === "None") return { _tag: "None" };
  const url = value["url"];
  return value["_tag"] === "Made" && typeof url === "string" ? { _tag: "Made", url } : undefined;
};

/** The thumbnails in the IndexedDB database `database`, of every vault this browser opened. */
export const indexedDbThumbnailCache = (database = "kushi-thumbnails"): ThumbnailCache => {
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

  /** What `use` gives on the store `name`; undefined when the browser refuses. */
  const run = async <T>(
    name: string,
    mode: IDBTransactionMode,
    use: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T | undefined> =>
    match(
      await fromPromise(
        async () => {
          const transaction = (await db()).transaction(name, mode);
          const request = settled(use(transaction.objectStore(name)));
          const [value] = await Promise.all([request, done(transaction)]);
          return value;
        },
        (cause) => new CacheUnavailable(cause),
      ),
      {
        Ok: ({ value }) => value,
        Err: () => {
          opened = undefined;
          return undefined;
        },
      },
    );

  return {
    read: async (hash) =>
      parseThumbnail(await run<unknown>(THUMBNAILS, "readonly", (store) => store.get(hash))),
    write: async (hash, thumbnail) => {
      await run(THUMBNAILS, "readwrite", (store) => store.put(thumbnail, hash));
    },
    readHash: async (file) => {
      const kept = await run<unknown>(HASHES, "readonly", (store) => store.get(hashKeyOf(file)));
      if (!isRecord(kept) || kept["version"] !== file.version) return undefined;
      const { hash } = kept;
      return typeof hash === "string" ? hash : undefined;
    },
    writeHash: async (file, hash) => {
      await run(HASHES, "readwrite", (store) =>
        store.put({ version: file.version, hash }, hashKeyOf(file)),
      );
    },
  };
};
