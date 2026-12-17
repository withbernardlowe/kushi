// Writes the kushi repo's own KV namespace and R2 bucket into wrangler.jsonc,
// for the CI setup wizard (scripts/setup-cloudflare.sh, see docs/deploy.md).
// A line edit rather than a JSON rewrite, so the file's comments survive.
import { parseJsonc } from "../self-host/self-host.ts";

export type StorageIds = {
  /** Production OAUTH_KV namespace id. */
  readonly kvId: string;
  /** Production ATTACHMENTS bucket name. */
  readonly bucket: string;
  /** Preview-only OAUTH_KV namespace id. */
  readonly previewKvId: string;
  /** Preview-only ATTACHMENTS bucket name. */
  readonly previewBucket: string;
};

export type StorageResult =
  | { readonly ok: true; readonly source: string }
  | { readonly ok: false; readonly problem: string };

const kvLine = (indent: string, id: string): string =>
  `${indent}"kv_namespaces": [{ "binding": "OAUTH_KV", "id": ${JSON.stringify(id)} }],`;

const r2Line = (indent: string, bucket: string): string =>
  `${indent}"r2_buckets": [{ "binding": "ATTACHMENTS", "bucket_name": ${JSON.stringify(bucket)} }],`;

const TOP = "  ";
const INNER = "    ";
const isKey = (line: string, indent: string, key: string): boolean =>
  line.startsWith(`${indent}"${key}":`);

const PREVIEW_COMMENT = [
  `${INNER}// Preview-only resources, shared by every PR's Preview, never the`,
  `${INNER}// production ones. Written by scripts/setup-cloudflare.sh storage.`,
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * wrangler.jsonc with OAUTH_KV and ATTACHMENTS bound to the given resources,
 * at the top level for production and in `previews` for PR previews. Replaces
 * earlier ids and the owner TODO in `previews`; refuses a layout it does not
 * recognise rather than guess.
 */
export const withStorage = (source: string, ids: StorageIds): StorageResult => {
  const lines = source.split("\n");
  const previewsStart = lines.findIndex((line) => isKey(line, TOP, "previews"));
  const previewsEnd =
    previewsStart === -1
      ? -1
      : lines.findIndex((line, i) => i > previewsStart && /^ {2}\},?$/.test(line));
  if (previewsStart === -1 || previewsEnd === -1) {
    return { ok: false, problem: "wrangler.jsonc 裡找不到 previews 區塊" };
  }
  const topKv = lines.findIndex((line) => isKey(line, TOP, "kv_namespaces"));
  const topR2 = lines.findIndex((line) => isKey(line, TOP, "r2_buckets"));
  if (topKv === -1 || topR2 === -1) {
    return { ok: false, problem: "wrangler.jsonc 頂層找不到 kv_namespaces 或 r2_buckets" };
  }

  const out: string[] = [];
  let inTodo = false;
  for (const [i, line] of lines.entries()) {
    if (i === topKv) {
      out.push(kvLine(TOP, ids.kvId));
      continue;
    }
    if (i === topR2) {
      out.push(r2Line(TOP, ids.bucket));
      continue;
    }
    if (i > previewsStart && i < previewsEnd) {
      // The owner TODO: its first line and the comment lines that follow it.
      if (line.startsWith(`${INNER}// TODO(owner): OAUTH_KV`)) inTodo = true;
      else if (inTodo && !line.startsWith(`${INNER}//`)) inTodo = false;
      if (inTodo) continue;
      if (isKey(line, INNER, "kv_namespaces") || isKey(line, INNER, "r2_buckets")) continue;
      if (PREVIEW_COMMENT.includes(line)) continue;
    }
    if (i === previewsEnd) {
      out.push(
        ...PREVIEW_COMMENT,
        kvLine(INNER, ids.previewKvId),
        r2Line(INNER, ids.previewBucket),
      );
    }
    out.push(line);
  }
  const result = out.join("\n");

  // Only one-line bindings can be edited this way: check the result says what we meant.
  const config = parseJsonc(result);
  const previews = isRecord(config) ? config["previews"] : undefined;
  const expected = (id: string, bucket: string) => ({
    kv_namespaces: [{ binding: "OAUTH_KV", id }],
    r2_buckets: [{ binding: "ATTACHMENTS", bucket_name: bucket }],
  });
  const pick = (value: unknown) =>
    isRecord(value)
      ? { kv_namespaces: value["kv_namespaces"], r2_buckets: value["r2_buckets"] }
      : {};
  if (
    !sameJson(pick(config), expected(ids.kvId, ids.bucket)) ||
    !sameJson(pick(previews), expected(ids.previewKvId, ids.previewBucket))
  ) {
    return {
      ok: false,
      problem: "wrangler.jsonc 的 kv_namespaces 或 r2_buckets 不是單行寫法，請手動修改",
    };
  }
  return { ok: true, source: result };
};
