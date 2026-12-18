// SHA-256 in the browser, by Web Crypto: native and fast on large
// attachments, where `@kushi/core`'s pure-JS one would hold the main thread.

/** The SHA-256 of `content` in 64 lowercase hex digits, as `@kushi/core`'s `sha256Hex` gives it. */
export const sha256Hex = async (content: Uint8Array<ArrayBuffer>): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", content)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
