// Path tokens (路徑代號): what stands for a path in the Diagnostic Log
// (診斷紀錄) once it leaves the device. A token is made from the path with a
// key each vault has of its own, so the app, the CLI and the server name the
// same file the same way, and nobody without the key can tell which it is.
import { nameOf, type NotePath, splitExtension } from "../../core/vault/index.ts";
import { panic } from "../../lib/result/index.ts";
import { hmacSha256Hex } from "../../lib/sha256/index.ts";
import { encodeUtf8 } from "../../lib/utf8/index.ts";

declare const pathKeyBrand: unique symbol;

/** A vault's key for path tokens: 32 random bytes in lowercase hex. Never logged. */
export type PathKey = string & { readonly [pathKeyBrand]: true };

/** How many random bytes a `PathKey` holds. */
export const PATH_KEY_BYTES = 32;

const isPathKey = (raw: string): raw is PathKey => /^[0-9a-f]{64}$/.test(raw);

/** `raw` as a key; undefined when it is not one. */
export const parsePathKey = (raw: unknown): PathKey | undefined =>
  typeof raw === "string" && isPathKey(raw) ? raw : undefined;

declare const pathTokenBrand: unique symbol;

/** What stands for a path: `f-` for a file or `d-` for a folder, then ten letters and digits. */
export type PathToken = string & { readonly [pathTokenBrand]: true };

/** Letters and digits that are not taken for one another: no i, l, o, u (Crockford's Base32). */
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
/** 50 bits: in a vault of a hundred thousand files, two share a token with odds of 1 in 200,000. */
const LENGTH = 10;

const isPathToken = (raw: string): raw is PathToken => /^[fd]-[0-9a-hjkmnp-tv-z]{10}$/.test(raw);

/** `raw` as a path token; undefined when it is not one. */
export const parsePathToken = (raw: unknown): PathToken | undefined =>
  typeof raw === "string" && isPathToken(raw) ? raw : undefined;

export type EntryKind = "file" | "folder";

/** The token of the `kind` at `path`, in the vault whose key is `key`. */
export const pathToken = (key: PathKey, kind: EntryKind, path: NotePath): PathToken => {
  // The hex digits of the key are the HMAC's key as they are: as random, and the same everywhere.
  const mac = hmacSha256Hex(encodeUtf8(key), encodeUtf8(path));
  let bits = BigInt(`0x${mac.slice(0, 16)}`);
  let letters = "";
  for (let index = 0; index < LENGTH; index++) {
    letters += ALPHABET.charAt(Number(bits & 31n));
    bits >>= 5n;
  }
  const token = `${kind === "file" ? "f" : "d"}-${letters}`;
  return isPathToken(token) ? token : panic("a path token came out in another form");
};

/** The extensions told beside a token. */
const EXTENSIONS: ReadonlySet<string> = new Set([
  ..."md txt canvas base json csv yaml yml html css js ts".split(" "),
  ..."png jpg jpeg gif webp avif svg heic bmp ico tif tiff".split(" "),
  ..."pdf doc docx xls xlsx ppt pptx epub zip".split(" "),
  ..."mp3 m4a wav ogg flac mp4 mov webm mkv".split(" "),
]);

/**
 * The extension of the file at `path`, lowercase; "other" for one that is not
 * well known, as what follows the last dot may be part of the name;
 * undefined when it has none.
 */
export const extensionOf = (path: NotePath): string | undefined => {
  const extension = splitExtension(nameOf(path))[1].slice(1).toLowerCase();
  if (extension === "") return undefined;
  return EXTENSIONS.has(extension) ? extension : "other";
};

/** `raw` as `extensionOf` gives one; undefined when it is not. */
export const parseExtension = (raw: unknown): string | undefined =>
  typeof raw === "string" && (raw === "other" || EXTENSIONS.has(raw)) ? raw : undefined;
