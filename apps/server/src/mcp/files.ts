// The MCP tool for reading any file in a vault, a note or an attachment
// (附件), with read access. Notes keep their text in the vault's Durable
// Object; an attachment's content is read from R2 by its hash.
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { panic, type Result, tryCatch } from "@kushi/core/lib/result/index.ts";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { imageMimeTypeOf, nameOf, splitExtension } from "@kushi/core/core/vault/index.ts";
import { refusal, atNote, PATH, VAULT_ID } from "./notes.ts";
import { failure, type McpGrant, success } from "./grant.ts";

/**
 * The largest file `read_file` gives, in bytes, by what it gives: an MCP
 * answer is one JSON message, and base64 makes bytes a third larger.
 */
export type ReadLimits = {
  /** Text: 1.5 MB, the largest note. */
  readonly text: number;
  /** An image to see: 5 MB, the largest image Claude takes. */
  readonly image: number;
  /** Any other file, as its bytes. */
  readonly other: number;
};

/** The limits of every deployment. */
export const READ_LIMITS: ReadLimits = { text: 1_500_000, image: 5_000_000, other: 10_000_000 };

const KIND_WORDS = { text: "text", image: "an image", other: "a file" } as const;

/** The answer for a file of `size` bytes, over the `kind` limit. */
const tooLarge = (
  path: string,
  size: number,
  limits: ReadLimits,
  kind: keyof ReadLimits,
): CallToolResult =>
  failure(
    { error: "too_large", size, limit: limits[kind] },
    `"${path}" is ${size.toLocaleString("en-US")} bytes; read_file gives ` +
      `${KIND_WORDS[kind]} of at most ${limits[kind].toLocaleString("en-US")} bytes.`,
  );

/** The images an agent is given to see, by MIME type: those MCP clients take. */
const SEEABLE_IMAGES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

/** `bytes` are not UTF-8. */
class NotUtf8 {
  readonly _tag = "NotUtf8";
}

/**
 * `bytes` as UTF-8 text, decoded natively: files up to 10 MB come through
 * here, too many for the pure-JS decoder within a Worker's CPU time. The BOM
 * is kept, as the file holds it.
 */
const utf8Text = (bytes: Uint8Array): Result<string, NotUtf8> =>
  tryCatch(
    () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
    () => new NotUtf8(),
  );

/** `bytes` in base64, as MCP carries binary content. */
const base64 = (bytes: Uint8Array): string => {
  let binary = "";
  const chunk = 0x8000;
  for (let start = 0; start < bytes.length; start += chunk) {
    binary += String.fromCharCode(...bytes.subarray(start, start + chunk));
  }
  return btoa(binary);
};

/** An image's answer: the image to see, and what it is as structured content. */
const image = (
  value: { path: string; mimeType: string; size: number; version: string },
  bytes: Uint8Array,
): CallToolResult => ({
  content: [{ type: "image", data: base64(bytes), mimeType: value.mimeType }],
  structuredContent: {
    path: value.path,
    kind: "image",
    mimeType: value.mimeType,
    size: value.size,
    version: value.version,
  },
});

/** MIME types of files other than images, by extension in lower case. */
const MIME_TYPES: ReadonlyMap<string, string> = new Map([
  ["pdf", "application/pdf"],
  ["zip", "application/zip"],
  ["mp3", "audio/mpeg"],
  ["m4a", "audio/mp4"],
  ["wav", "audio/wav"],
  ["mp4", "video/mp4"],
]);

/** The MIME type of the file at `path`, told by its extension. */
const mimeTypeOf = (path: string): string =>
  imageMimeTypeOf(path) ??
  MIME_TYPES.get(splitExtension(nameOf(path))[1].slice(1).toLowerCase()) ??
  "application/octet-stream";

/** The URI an embedded resource names the file at `path` in `vault` by. */
const resourceUri = (vault: string, path: string): string =>
  `kushi://${encodeURIComponent(vault)}/${path.split("/").map(encodeURIComponent).join("/")}`;

/** A file's answer as its bytes, an embedded resource, and what it is as structured content. */
const binary = (
  value: { vault: string; path: string; mimeType: string; size: number; version: string },
  bytes: Uint8Array,
): CallToolResult => ({
  content: [
    {
      type: "resource",
      resource: {
        uri: resourceUri(value.vault, value.path),
        mimeType: value.mimeType,
        blob: base64(bytes),
      },
    },
  ],
  structuredContent: {
    path: value.path,
    kind: "binary",
    mimeType: value.mimeType,
    size: value.size,
    version: value.version,
  },
});

export const registerFileTools = (server: McpServer, grant: McpGrant): void => {
  server.registerTool(
    "read_file",
    {
      description:
        "Reads any file in a vault, a note or not (code, JSON, an image, a PDF), " +
        "with its version. Text comes as text, an image (PNG, JPEG, GIF, WebP) as an " +
        "image to see, any other file as its bytes (base64) with a MIME type. A file " +
        `larger than ${READ_LIMITS.text.toLocaleString("en-US")} bytes of text, ` +
        `${READ_LIMITS.image.toLocaleString("en-US")} bytes of image or ` +
        `${READ_LIMITS.other.toLocaleString("en-US")} bytes otherwise is refused with its size.`,
      inputSchema: z.object({ vault: VAULT_ID, path: PATH }),
      annotations: { readOnlyHint: true },
    },
    async ({ vault: id, path: raw }) =>
      atNote(grant, id, raw, "read", async (vault, path) => {
        const read = await vault.read(path);
        if (read._tag === "Err") return refusal(read.error, raw);
        const limits = grant.env.TEST_READ_LIMITS ?? READ_LIMITS;
        const { version, hash, text: stored } = read.value;
        if (stored !== null) {
          const size = encodeUtf8(stored).byteLength;
          if (size > limits.text) return tooLarge(raw, size, limits, "text");
          return success({ path: raw, kind: "text", content: stored, version });
        }
        const object = await grant.env.ATTACHMENTS.get(hash);
        if (object === null) return panic(`The attachment ${hash} is missing from R2.`);
        const { size } = object;
        const mimeType = imageMimeTypeOf(raw);
        const seeable = mimeType !== undefined && SEEABLE_IMAGES.has(mimeType);
        const kind = seeable ? "image" : "other";
        if (size > limits[kind]) {
          await object.body.cancel();
          return tooLarge(raw, size, limits, kind);
        }
        const bytes = new Uint8Array(await object.arrayBuffer());
        if (seeable) return image({ path: raw, mimeType, size, version }, bytes);
        const text = utf8Text(bytes);
        if (text._tag === "Ok") {
          if (size > limits.text) return tooLarge(raw, size, limits, "text");
          return success({ path: raw, kind: "text", content: text.value, version });
        }
        return binary({ vault: id, path: raw, mimeType: mimeTypeOf(raw), size, version }, bytes);
      }),
  );
};
