// SHA-256 with the Web Crypto API, as lowercase hex: content hashes of
// attachments, and hashes of codes, sessions and tokens kept instead of the
// secrets themselves. Async, unlike @kushi/core/lib/sha256, so large
// attachments hash in native code.

/** The SHA-256 of `content` (UTF-8 for text), in lowercase hex. */
export const sha256Hex = async (content: string | Uint8Array<ArrayBuffer>): Promise<string> => {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
};
