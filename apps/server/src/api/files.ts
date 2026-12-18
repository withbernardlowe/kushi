// A file's content on its way into and out of a vault (ADR 0015). Notes keep
// their text in the vault's Durable Object. Attachments go to R2 under their
// SHA-256 straight from the Worker: an upload with a `Kushi-Hash` streams
// its body into R2, which checks the hash as it writes, and the vault only
// records the hash at the path. Reads stream attachments back from R2. So an
// attachment never crosses the Durable Object's RPC, which carries 32 MiB.
import { fromPromise, panic } from "@kushi/core/lib/result/index.ts";
import { decodeUtf8, encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { isNote, type NotePath } from "@kushi/core/core/vault/index.ts";
import { type ErrorBody, HASH_HEADER } from "@kushi/core/sync/http-server-vault.ts";
import { exceededLimit, SIZE_LIMITS, type SizeLimits } from "@kushi/core/sync/limits.ts";
import type { ContentHash, Written } from "@kushi/core/sync/protocol.ts";
import type { Env } from "../env.ts";
import { sha256Hex } from "../sha256.ts";
import type { Outcome, StoredContent, VaultObject } from "../vault/vault-object.ts";
import { badRequest } from "./answers.ts";

/** How an upload lands in the vault once its content is stored: create, or write over `expected`. */
export type Landing = { readonly create: true } | { readonly expected: string };

const refused = (error: ErrorBody): Outcome<never> => ({ _tag: "Err", error });

const tooLarge = (limit: number, message?: string): Outcome<never> =>
  refused({ error: "too_large", limit, ...(message === undefined ? {} : { message }) });

/** An R2 put refused because the body's SHA-256 is not the one given. */
const CHECKSUM_MISMATCH = "(10037)";

/** An upload's body. */
type Body = NonNullable<Request["body"]>;

/** The SHA-256 of a stream, and how many bytes it held, read through without keeping them. */
const digestOf = async (body: Body) => {
  const digest = new crypto.DigestStream("SHA-256");
  await body.pipeTo(digest);
  const hash = [...new Uint8Array(await digest.digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return { hash, size: Number(digest.bytesWritten) };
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
  const length = Number(request.headers.get("Content-Length") ?? Number.NaN);
  if (length > limits.attachment) return tooLarge(limits.attachment);

  // An attachment with its hash streams into R2. A note, or what may be one,
  // is read whole: it is small, and whether it is UTF-8 decides where it goes.
  if (claimed !== null && !isNote(path) && request.body !== null) {
    const stored = await streamAttachment(env, request.body, claimed, limits);
    if (stored._tag === "Err") return stored;
    return landAttachment(vault, path, claimed, landing, actor);
  }

  if (claimed === null && length > limits.unhashedUpload) return unhashedTooLarge(limits);
  const content = new Uint8Array(await request.arrayBuffer());
  const limit = exceededLimit(path, content, limits);
  if (limit !== undefined) return tooLarge(limit);
  if (claimed === null && content.byteLength > limits.unhashedUpload) {
    return unhashedTooLarge(limits);
  }
  const hash = await sha256Hex(content);
  if (claimed !== null && claimed !== hash) return refused({ error: "hash_mismatch" });
  if (isNote(path) && decodeUtf8(content)._tag === "Ok") {
    return "create" in landing
      ? vault.create(path, content, actor)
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
    ? vault.createAttachment(path, hash, actor)
    : vault.writeAttachment(path, hash, landing.expected, actor);

/**
 * Streams `body` into R2 under `hash`, which R2 checks as it writes. When R2
 * already has that content it is not written again, but the body is still
 * hashed: R2 is shared by every vault, and knowing a hash must not be enough
 * to put that content at a path and read it.
 */
const streamAttachment = async (
  env: Env,
  body: Body,
  hash: ContentHash,
  limits: SizeLimits,
): Promise<Outcome<null>> => {
  const bucket = env.ATTACHMENTS;
  if ((await bucket.head(hash)) !== null) {
    const read = await digestOf(body);
    if (read.size > limits.attachment) return tooLarge(limits.attachment);
    return read.hash === hash ? { _tag: "Ok", value: null } : refused({ error: "hash_mismatch" });
  }
  const put = await fromPromise(
    () => bucket.put(hash, body, { sha256: hash }),
    (cause) => cause,
  );
  if (put._tag === "Err") {
    return String(put.error).includes(CHECKSUM_MISMATCH)
      ? refused({ error: "hash_mismatch" })
      : panic(`R2 did not store the attachment ${hash}.`, put.error);
  }
  // A body without a Content-Length is only measured once stored.
  if (put.value.size > limits.attachment) {
    await bucket.delete(hash);
    return tooLarge(limits.attachment);
  }
  return { _tag: "Ok", value: null };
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
