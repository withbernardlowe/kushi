// The Diagnostic Log over HTTP: the headers that join a device's events with
// the server's, and the URLs. None of it is part of `ServerVault`: it is not
// what a vault holds.
//
// The server writes events to Workers Logs, which keeps at most 256 KB for
// all that one request logs, not for each line; what is over is lost. So a
// batch of events sent at once has to stay well below that together.
import { isRecord } from "../../lib/record/index.ts";
import type { SentEvent } from "./event.ts";
import { parsePathKey, type PathKey } from "./path-token.ts";

/** The request header with the ID of the operation a request is part of (`Operation.id`). */
export const OPERATION_HEADER = "Kushi-Operation";
/** The request header with the client's own ID of the request. */
export const REQUEST_HEADER = "Kushi-Request";

/** The URLs of the Diagnostic Log, relative to the server's origin. */
export const diagnosticsPaths = {
  /**
   * GET: the vault's key for path tokens, as a `PathKeyBody`, always the same
   * one. For who may read the vault, but no integration key. A server from
   * before it answers 404 no_such_route.
   */
  pathKey: (vault: string) => `/api/vaults/${encodeURIComponent(vault)}/path-key`,
  /**
   * POST: a batch of a device's events of the vault, a `DiagnosticsBody` of at
   * most `BATCH_EVENTS` and `BATCH_MAX_BYTES`, answering 204. For who may read
   * the vault, but no integration key. The server leaves out what it does not
   * know and what is older than `EVENT_AGE_MS`. One from before it answers
   * 404 no_such_route.
   */
  events: (vault: string) => `/api/vaults/${encodeURIComponent(vault)}/diagnostics`,
} as const;

/** A batch of events, and the device's clock as it sent them, in milliseconds. */
export type DiagnosticsBody = { readonly sentAt: number; readonly events: readonly SentEvent[] };

export type PathKeyBody = { readonly key: PathKey };

/** The key in the answer to `diagnosticsPaths.pathKey`; undefined when it holds none. */
export const parsePathKeyBody = (raw: unknown): PathKey | undefined =>
  isRecord(raw) ? parsePathKey(raw["key"]) : undefined;
