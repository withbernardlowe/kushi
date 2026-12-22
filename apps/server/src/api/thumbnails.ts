// Thumbnails (縮圖): Cloudflare Images makes one from the image in R2 the
// first time it is asked for, and R2 keeps it beside the attachments, so an
// image is transformed once whatever vaults and paths hold it. What has none
// is not kept: it is told from the file again, mostly without asking Images.
import { fromPromise, panic } from "@kushi/core/lib/result/index.ts";
import { HASH_HEADER } from "@kushi/core/sync/http-server-vault.ts";
import type { ContentHash } from "@kushi/core/sync/protocol.ts";
import {
  canHaveThumbnail,
  MAX_THUMBNAIL_SOURCE_BYTES,
  THUMBNAIL_HEAD_BYTES,
  THUMBNAIL_SIZE,
} from "@kushi/core/sync/thumbnails.ts";
import type { Env } from "../env.ts";
import { NO_STORE, reply } from "../reply.ts";
import type { StoredContent } from "../vault/vault-object.ts";
import { refusal } from "./answers.ts";

const TYPE = "image/webp";

/** Where R2 keeps the thumbnail of the image `hash`. Another way of making them needs another prefix. */
const keyOf = (hash: ContentHash) =>
  `thumbnails/${THUMBNAIL_SIZE}x${THUMBNAIL_SIZE}-cover-webp/${hash}`;

/**
 * Whether Images failed for what the image is, so it always will, rather
 * than for now. Only what is surely about the image counts, as a client
 * remembers it: the quota used up (9422), a timeout, and any code not known
 * here are for now.
 */
const isAboutTheImage = (error: unknown): boolean => {
  if (!(error instanceof Error) || !("code" in error)) return false;
  switch (error.code) {
    case 9412: // Not an image.
    case 9413: // Over 100 megapixels.
    case 9520: // A format Images does not take.
      return true;
    case 9523:
      // Images could not decode it. But the binding also gives this code to
      // an error response without one, such as a 500, in other words.
      return error.message.startsWith("IMAGES_TRANSFORM_");
    default:
      return false;
  }
};

/** Whether the attachment `hash` may have a thumbnail, by its size and first bytes. */
const mayHaveThumbnail = async (bucket: R2Bucket, hash: ContentHash): Promise<boolean> => {
  const stored = await bucket.head(hash);
  if (stored === null) return panic(`The attachment ${hash} is missing from R2.`);
  if (stored.size < THUMBNAIL_HEAD_BYTES || stored.size > MAX_THUMBNAIL_SOURCE_BYTES) return false;
  const start = await bucket.get(hash, { range: { offset: 0, length: THUMBNAIL_HEAD_BYTES } });
  if (start === null) return panic(`The attachment ${hash} is missing from R2.`);
  return canHaveThumbnail(new Uint8Array(await start.arrayBuffer()), stored.size);
};

/** Has Cloudflare Images make the thumbnail of the image in `source`. */
const transformed = async (images: ImagesBinding, source: ReadableStream<Uint8Array>) => {
  const made = await images
    .input(source)
    .transform({ width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE, fit: "cover" })
    .output({ format: TYPE, anim: false });
  return { type: made.contentType(), content: await made.response().arrayBuffer() };
};

/** The response to a request for the thumbnail of `file`, as the vault read it. */
export const thumbnailResponse = async (env: Env, file: StoredContent): Promise<Response> => {
  const { hash } = file;
  const none = () => refusal({ error: "no_thumbnail", hash });
  if (file.text !== null) return none();

  const respond = (content: ArrayBuffer | ReadableStream, size: number) =>
    new Response(content, {
      headers: {
        ...NO_STORE,
        "Content-Type": TYPE,
        "Content-Length": String(size),
        [HASH_HEADER]: hash,
      },
    });
  const bucket = env.ATTACHMENTS;
  const kept = await bucket.get(keyOf(hash));
  if (kept !== null) return respond(kept.body, kept.size);

  if (!(await mayHaveThumbnail(bucket, hash))) return none();
  const image = await bucket.get(hash);
  if (image === null) return panic(`The attachment ${hash} is missing from R2.`);
  const made = await fromPromise(
    // oxlint-disable-next-line typescript/no-unsafe-argument -- R2 streams bytes; its type leaves the chunk any
    () => transformed(env.IMAGES, image.body),
    (cause) => cause,
  );
  if (made._tag === "Err") {
    if (isAboutTheImage(made.error)) return none();
    // oxlint-disable-next-line no-console -- Workers Logs is where the owner sees the quota is used up
    console.error(`Cloudflare Images made no thumbnail of ${hash} for now:`, made.error);
    return reply(503, { error: "thumbnail_unavailable" });
  }
  // Images hands back unchanged what it does not transform, such as a very large animation.
  if (made.value.type !== TYPE) return none();
  const { content } = made.value;
  await bucket.put(keyOf(hash), content, { httpMetadata: { contentType: TYPE } });
  return respond(content, content.byteLength);
};
