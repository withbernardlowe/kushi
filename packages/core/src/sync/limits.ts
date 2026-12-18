// How large a file a Kushi server takes. The same on every deployment: the
// server checks before it writes, and a client checks with the same numbers
// before it sends, though the server's word is final. Tests make them small
// (`SizeLimits`), so they need not send 100 MB.
import { isNote } from "../core/vault/index.ts";
import { decodeUtf8 } from "../lib/utf8/index.ts";

/**
 * The largest attachment (附件), in bytes: 100 MB, the largest request body
 * Cloudflare's Free and Pro plans let through.
 */
export const MAX_ATTACHMENT_BYTES = 100_000_000;

/**
 * The largest note, in bytes of UTF-8: 1.5 MB, within the 2 MB a row of a
 * Durable Object's SQLite holds (a note's row, and each of its history
 * versions, holds its whole text beside its path).
 */
export const MAX_NOTE_BYTES = 1_500_000;

/**
 * The largest upload without a `Kushi-Hash` header, in bytes: 32 MB. Without
 * the hash the server reads the whole body to hash it itself; within the
 * 32 MiB one Durable Object RPC carries.
 */
export const MAX_UNHASHED_UPLOAD_BYTES = 32_000_000;

/** The limits a server holds uploads to, in bytes. */
export type SizeLimits = {
  readonly attachment: number;
  readonly note: number;
  readonly unhashedUpload: number;
};

/** The limits of every deployment. */
export const SIZE_LIMITS: SizeLimits = {
  attachment: MAX_ATTACHMENT_BYTES,
  note: MAX_NOTE_BYTES,
  unhashedUpload: MAX_UNHASHED_UPLOAD_BYTES,
};

/**
 * The limit `content` at `path` is over, or undefined when it is within its
 * limit. A note is a `.md` file in UTF-8 and is held to the note's limit; any
 * other file, a `.md` file that is not UTF-8 too, is an attachment. The
 * limit for uploads without a hash is the server's to check, not this.
 */
export const exceededLimit = (
  path: string,
  content: Uint8Array,
  limits: SizeLimits,
): number | undefined => {
  const size = content.byteLength;
  if (size > limits.note && isNote(path) && decodeUtf8(content)._tag === "Ok") return limits.note;
  return size > limits.attachment ? limits.attachment : undefined;
};

const SIZE_UNITS = ["B", "KB", "MB", "GB", "TB"];

/**
 * A size in bytes as Kushi writes it: in powers of 1000, as the limits are
 * set, to one decimal at most: `6 B`, `12 KB`, `1.5 MB`, `120 MB`.
 */
export const sizeLabel = (bytes: number): string => {
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < SIZE_UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value.toLocaleString("zh-TW", { maximumFractionDigits: 1 })} ${SIZE_UNITS[unit] ?? ""}`;
};

/** Why a file too large did not sync: its `size` and the `limit` it is over. */
export const tooLargeLabel = (size: number, limit: number): string =>
  `${sizeLabel(size)}，超過 ${sizeLabel(limit)} 的上限`;
