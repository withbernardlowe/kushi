// HMAC-SHA-256 (RFC 2104), synchronous like the SHA-256 it is made of.
import { sha256Hex } from "./sha256.ts";

/** SHA-256 takes its input in blocks of this many bytes. */
const BLOCK = 64;

const bytesOf = (hex: string): Uint8Array =>
  Uint8Array.from({ length: hex.length / 2 }, (_, index) =>
    Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16),
  );

const joined = (first: Uint8Array, second: Uint8Array): Uint8Array => {
  const both = new Uint8Array(first.length + second.length);
  both.set(first);
  both.set(second, first.length);
  return both;
};

/** The HMAC-SHA-256 of `message` under `key`, as 64 lowercase hex digits. */
export const hmacSha256Hex = (key: Uint8Array, message: Uint8Array): string => {
  const block = new Uint8Array(BLOCK);
  block.set(key.length > BLOCK ? bytesOf(sha256Hex(key)) : key);
  const inner = sha256Hex(
    joined(
      block.map((byte) => byte ^ 0x36),
      message,
    ),
  );
  return sha256Hex(
    joined(
      block.map((byte) => byte ^ 0x5c),
      bytesOf(inner),
    ),
  );
};
