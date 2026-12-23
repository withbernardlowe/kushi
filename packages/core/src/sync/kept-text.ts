// Which files keep their content as text in the vault's Durable Object
// (ADR 0015): the notes, and the task store (任務庫). Every other file is an
// attachment in R2, where nothing is ever deleted. The in-memory server tells
// them apart too, as their history is kept differently.
import { decodeUtf8 } from "../lib/utf8/index.ts";
import { isNote } from "../core/vault/index.ts";
import { taskStorePath } from "../core/tasks/task-store-path.ts";
import type { SizeLimits } from "./limits.ts";

/**
 * Whether the file at `path` may keep its text in the vault, so that its
 * content must be read to tell. `size` is its size in bytes, when known.
 */
export const mayKeepText = (path: string, limits: SizeLimits, size?: number): boolean =>
  isNote(path) || (path === taskStorePath && (size === undefined || size <= limits.note));

/**
 * Whether `content` at `path` is kept as text in the vault: UTF-8, in a file
 * that may be. The task store is written again with every task ticked, so in
 * R2 each write would stay for good. Over a note's limit, which is what a row
 * holds, it goes to R2 all the same; a note that large is refused before
 * (`exceededLimit`).
 */
export const isKeptAsText = (path: string, content: Uint8Array, limits: SizeLimits): boolean =>
  mayKeepText(path, limits, content.byteLength) && decodeUtf8(content)._tag === "Ok";
