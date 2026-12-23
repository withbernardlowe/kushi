// A file's content on its way into and out of a vault (ADR 0015). Notes and
// the task store keep their text in the vault's Durable Object (see
// `isKeptAsText`). Attachments go to R2 under their
// SHA-256 straight from the Worker: an upload with a `Kushi-Hash` streams
// its body into R2, which checks the hash as it writes, and the vault only
// records the hash at the path. Reads stream attachments back from R2. So an
// attachment never crosses the Durable Object's RPC, which carries 32 MiB.
import { fromPromise, panic } from "@kushi/core/lib/result/index.ts";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import type { NotePath } from "@kushi/core/core/vault/index.ts";
import { type ErrorBody, HASH_HEADER } from "@kushi/core/sync/http-server-vault.ts";
import { isKeptAsText, mayKeepText } from "@kushi/core/sync/kept-text.ts";
import { exceededLimit, SIZE_LIMITS, type SizeLimits } from "@kushi/core/sync/limits.ts";
import type { ContentHash, Written } from "@kushi/core/sync/protocol.ts";
import type { Env } from "../env.ts";
import { sha256Hex } from "../sha256.ts";
import type { Outcome, StoredContent, VaultObject } from "../vault/vault-object.ts";
import { badRequest } from "./answers.ts";

/**
 * How an upload lands in the vault once its content is stored: create (a
 * conflict copy of `conflictOf`, when given), or write over `expected`.
 */
export type Landing =
  | { readonly create: true; readonly conflictOf?: NotePath }
  | { readonly expected: string };

const refused = (error: ErrorBody): Outcome<never> => ({ _tag: "Err", error });

const tooLarge = (limit: number, message?: string): Outcome<never> =>
  refused({ error: "too_large", limit, ...(message === undefined ? {} : { message }) });

/** An upload's body. */
type Body = NonNullable<Request["body"]>;

const hexOf = (digest: ArrayBuffer): string =>
  [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** The SHA-256 of a stream, and how many bytes it held, read through without keeping them. */
const digestOf = async (body: Body) => {
  const digest = new crypto.DigestStream("SHA-256");
  await body.pipeTo(digest);
  return { hash: hexOf(await digest.digest), size: Number(digest.bytesWritten) };
};

/**
 * `body` read whole, or undefined once it holds more than `most` bytes:
 * then it is read no further, so a body without a Content-Length is not
 * read to its end to be refused.
 */
export const readAtMost = async (
  body: Body,
  most: number,
): Promise<Uint8Array<ArrayBuffer> | undefined> => {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const read of body) {
    const chunk: unknown = read;
    if (!(chunk instanceof Uint8Array)) return panic("A request body streams bytes.");
    size += chunk.byteLength;
    // Leaving the loop early cancels the body.
    if (size > most) return undefined;
    chunks.push(chunk);
  }
  const content = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    content.set(chunk, at);
    at += chunk.byteLength;
  }
  return content;
};

/**
 * Stores an upload's content (PUT files) and lands it at `path` in `vault`:
 * the response the API answers with, the `Written` on success.
 */
export const storeUpload = async (
  request: Request,
  env: Env,
  vault: DurableObjectStub<VaultObject>,
  path: NotePath,
  landing: Landing,
  actor: string,
): Promise<Response | Outcome<Written>> => {
  const limits = env.TEST_SIZE_LIMITS ?? SIZE_LIMITS;
  const claimed = request.headers.get(HASH_HEADER);
  if (claimed !== null && !/^[0-9a-f]{64}$/.test(claimed)) {
    return badRequest(`${HASH_HEADER} is a SHA-256 in 64 lowercase hex digits.`);
  }
  const declared = request.headers.get("Content-Length");
  const length = declared === null ? undefined : Number(declared);
  if (length !== undefined && length > limits.attachment) return tooLarge(limits.attachment);

  // An attachment with its hash streams into R2. A note, the task store, or
  // what may be one, is read whole: it is small, and whether it is UTF-8
  // decides where it goes.
  if (claimed !== null && !mayKeepText(path, limits, length) && request.body !== null) {
    // R2 takes only a stream of known length; Kushi's own clients always send one.
    if (length === undefined) {
      return badRequest(`An upload with ${HASH_HEADER} needs a Content-Length.`);
    }
    const stored = await streamAttachment(env, request.body, claimed, length);
    if (stored._tag === "Err") return stored;
    return landAttachment(vault, path, claimed, landing, actor);
  }

  const most = claimed === null ? limits.unhashedUpload : limits.attachment;
  const over = () => (claimed === null ? unhashedTooLarge(limits) : tooLarge(limits.attachment));
  if (length !== undefined && length > most) return over();
  const content = request.body === null ? new Uint8Array() : await readAtMost(request.body, most);
  if (content === undefined) return over();
  const limit = exceededLimit(path, content, limits);
  if (limit !== undefined) return tooLarge(limit);
  const hash = await sha256Hex(content);
  if (claimed !== null && claimed !== hash) return refused({ error: "hash_mismatch" });
  if (isKeptAsText(path, content, limits)) {
    return "create" in landing
      ? vault.create(path, content, actor, landing.conflictOf)
      : vault.write(path, content, landing.expected, actor);
  }
  const bucket = env.ATTACHMENTS;
  if ((await bucket.head(hash)) === null) await bucket.put(hash, content, { sha256: hash });
  return landAttachment(vault, path, hash, landing, actor);
};

const unhashedTooLarge = (limits: SizeLimits) =>
  tooLarge(
    limits.unhashedUpload,
    `An upload without ${HASH_HEADER} (the SHA-256 of its content) takes at most ${limits.unhashedUpload} bytes; send ${HASH_HEADER} to upload more.`,
  );

const landAttachment = async (
  vault: DurableObjectStub<VaultObject>,
  path: NotePath,
  hash: ContentHash,
  landing: Landing,
  actor: string,
): Promise<Outcome<Written>> =>
  "create" in landing
    ? vault.createAttachment(path, hash, actor, landing.conflictOf)
    : vault.writeAttachment(path, hash, landing.expected, actor);

/**
 * Streams `body`, `length` bytes, into R2 under `hash`, which R2 checks as
 * it writes. The Worker hashes the body on its way through too, so a put
 * R2 refuses is told apart: content that is not `hash` is the client's
 * mistake, anything else R2's failure. When R2 already has that content it
 * is not written again, but the body is still hashed: R2 is shared by every
 * vault, and knowing a hash must not be enough to put that content at a
 * path and read it.
 */
const streamAttachment = async (
  env: Env,
  body: Body,
  hash: ContentHash,
  length: number,
): Promise<Outcome<null>> => {
  const bucket = env.ATTACHMENTS;
  const mismatch = refused({ error: "hash_mismatch" });
  if ((await bucket.head(hash)) !== null) {
    return (await digestOf(body)).hash === hash ? { _tag: "Ok", value: null } : mismatch;
  }
  const digest = new crypto.DigestStream("SHA-256");
  const hashing = digest.getWriter();
  /** Whether the whole body went through, so the digest is of all of it. */
  let whole = false;
  const through = new TransformStream<Uint8Array, Uint8Array>({
    transform: async (chunk, controller) => {
      await hashing.write(chunk);
      controller.enqueue(chunk);
    },
    flush: async () => {
      await hashing.close();
      whole = true;
    },
  });
  // A stream R2 takes, of known length; it errors if the body is not that long.
  const sized = new FixedLengthStream(length);
  const piped = body
    .pipeThrough(through)
    .pipeTo(sized.writable)
    .catch(() => undefined);
  const put = await fromPromise(
    () => bucket.put(hash, sized.readable, { sha256: hash }),
    (cause) => cause,
  );
  await piped;
  if (put._tag === "Ok") return { _tag: "Ok", value: null };
  if (whole && hexOf(await digest.digest) !== hash) return mismatch;
  return panic(`R2 did not store the attachment ${hash}.`, put.error);
};

/** The response of a read: a note's text, or an attachment streamed from R2. */
export const contentResponse = async (
  env: Env,
  stored: StoredContent,
  headers: Record<string, string>,
): Promise<Response> => {
  if (stored.text !== null) return new Response(encodeUtf8(stored.text), { headers });
  const object = await env.ATTACHMENTS.get(stored.hash);
  if (object === null) return panic(`The attachment ${stored.hash} is missing from R2.`);
  return new Response(object.body, {
    headers: { ...headers, "Content-Length": String(object.size) },
  });
};
