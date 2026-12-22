// Where the thumbnail (縮圖) of an image comes from: this device when it
// keeps it, else the vault's Kushi server when it has one (`thumbnail`, a
// capability), else the image itself, scaled down in the browser.
import { imageMimeTypeOf, type NotePath, type Vault } from "@kushi/core/core/vault/index.ts";
import { type AsyncResult, fromPromise, match } from "@kushi/core/lib/result/index.ts";
import type { Capabilities, ExtendedCapabilities } from "@kushi/core/sync/capabilities.ts";
import type { ContentHash } from "@kushi/core/sync/protocol.ts";
import { canHaveThumbnail } from "@kushi/core/sync/thumbnails.ts";
import { remoteOf } from "./remote-vault.ts";
import { sha256Hex } from "./sha256.ts";
import { shrinkImage } from "./shrink-image.ts";
import type { KeptThumbnail, ThumbnailCache } from "./thumbnail-cache.ts";

/** An image's thumbnail as a URL to draw, or undefined when it has none. */
export type ThumbnailFound = { readonly url: string | undefined };

export type ThumbnailSource = {
  /** How many thumbnails to ask for at once. */
  readonly atOnce: number;
  /**
   * The thumbnail of the image at `path`, at the version `listed` has, if
   * it has one; undefined when it cannot be had now, only later.
   */
  readonly read: (
    path: NotePath,
    listed: ReadonlyMap<NotePath, string | undefined>,
  ) => Promise<ThumbnailFound | undefined>;
};

/** How many thumbnails the server is asked for at once. */
const ASK_AT_ONCE = 6;

/** How many images are read whole and scaled down at once: each may be 20 MB, and many more once decoded. */
const SHRINK_AT_ONCE = 2;

const NONE: ThumbnailFound = { url: undefined };

const found = (kept: KeptThumbnail): ThumbnailFound => (kept._tag === "Made" ? kept : NONE);

/** The bytes were not what they should be, or could not be read. */
class Unreadable {
  readonly _tag = "Unreadable";
  constructor(readonly cause: unknown) {}
}

/** `blob` as a `data:` URL: kept as it is, and nothing to revoke once no row shows it. */
const dataUrlOf = (blob: Blob): AsyncResult<string, Unreadable> =>
  fromPromise(
    () =>
      new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener("load", () => {
          const { result } = reader;
          if (typeof result === "string") resolve(result);
          else reject(new TypeError("readAsDataURL gave no string"));
        });
        reader.addEventListener("error", () => reject(reader.error));
        reader.readAsDataURL(blob);
      }),
    (cause) => new Unreadable(cause),
  );

/** Whether the browser can draw `blob`, so no row shows a broken image. */
const canDraw = async (blob: Blob): Promise<boolean> =>
  match(
    await fromPromise(
      () => createImageBitmap(blob),
      (cause) => new Unreadable(cause),
    ),
    {
      Ok: ({ value }) => {
        value.close();
        return true;
      },
      Err: () => false,
    },
  );

/**
 * From the server: the file list has each image's hash, so what this device
 * keeps is found without asking, offline too, and an image with new content
 * is asked for again.
 */
const fromServer = (
  hashes: () => ReadonlyMap<NotePath, ContentHash>,
  thumbnail: ExtendedCapabilities["thumbnail"],
  cache: ThumbnailCache,
): ThumbnailSource => {
  let known: {
    readonly listingKey: unknown;
    readonly hashes: ReadonlyMap<NotePath, ContentHash>;
  } = {
    listingKey: undefined,
    hashes: new Map(),
  };
  /**
   * The hash of the image at `path`; every file's are taken together, once a
   * listing. `listingKey` is the listing, looked at only for being the same
   * object as the last time.
   */
  const hashAt = (path: NotePath, listingKey: unknown): ContentHash | undefined => {
    if (known.listingKey !== listingKey) known = { listingKey, hashes: hashes() };
    return known.hashes.get(path);
  };
  /** Whether the server is from before thumbnails: it is not asked again until the vault is opened anew. */
  let tooOld = false;
  return {
    atOnce: ASK_AT_ONCE,
    read: async (path, listed) => {
      const hash = hashAt(path, listed);
      const kept = hash === undefined ? undefined : await cache.read(hash);
      if (kept !== undefined) return found(kept);
      if (tooOld) return NONE;
      const answer = await thumbnail(path);
      if (answer._tag === "Err") {
        const { error } = answer;
        if (error._tag !== "NoThumbnail") return undefined;
        if (error.hash === undefined) tooOld = true;
        else await cache.write(error.hash, { _tag: "None" });
        return NONE;
      }
      const image = new Blob([answer.value.content], { type: "image/webp" });
      const url = (await canDraw(image)) ? await dataUrlOf(image) : undefined;
      if (url?._tag !== "Ok") return NONE;
      // By the hash it was made from: the image may have changed since it was listed.
      await cache.write(answer.value.hash, { _tag: "Made", url: url.value });
      return { url: url.value };
    },
  };
};

/**
 * Made in the browser from the image itself. Its hash is known once it was
 * read, and kept with its version, so it is not read again until it changes.
 */
const fromImage = (vault: Vault, cache: ThumbnailCache): ThumbnailSource => ({
  atOnce: SHRINK_AT_ONCE,
  read: async (path, listed) => {
    const version = listed.get(path);
    // Without a version, nothing would tell that it changed: its hash is not kept.
    const file = version === undefined ? undefined : { vault: vault.name, path, version };
    const hashBefore = file && (await cache.readHash(file));
    const before = hashBefore === undefined ? undefined : await cache.read(hashBefore);
    if (before !== undefined) return found(before);
    // One the first sync has not brought down yet is not downloaded for this too: it has its thumbnail after.
    const read = await (remoteOf(vault)?.readInFolder ?? vault.readBytes)(path);
    if (read._tag === "Err") return undefined;
    const content = read.value;
    const hash = await sha256Hex(content);
    if (file !== undefined) await cache.writeHash(file, hash);
    const same = await cache.read(hash);
    if (same !== undefined) return found(same);
    if (!canHaveThumbnail(content, content.byteLength)) {
      await cache.write(hash, { _tag: "None" });
      return NONE;
    }
    const made = await shrinkImage(new Blob([content], { type: imageMimeTypeOf(path) ?? "" }));
    if (made._tag === "Err") return made.error._tag === "NotAnImage" ? NONE : undefined;
    const url = await dataUrlOf(made.value);
    if (url._tag === "Err") return undefined;
    await cache.write(hash, { _tag: "Made", url: url.value });
    return { url: url.value };
  },
});

/** Where the thumbnails of the images of `vault` come from, what is made or downloaded kept in `cache`. */
export const thumbnailSource = (
  vault: Vault,
  { thumbnail }: Capabilities,
  cache: ThumbnailCache,
): ThumbnailSource =>
  thumbnail === undefined
    ? fromImage(vault, cache)
    : fromServer(() => remoteOf(vault)?.hashes?.() ?? new Map(), thumbnail, cache);
