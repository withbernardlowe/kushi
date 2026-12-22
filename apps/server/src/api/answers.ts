// The API's answers to what a vault operation gave, and to requests that do
// not fit it: shared by the routes (./routes.ts) and appending (./append.ts).
import type { ErrorBody } from "@kushi/core/sync/http-server-vault.ts";
import { reply } from "../reply.ts";
import type { Outcome } from "../vault/vault-object.ts";

export const refuse = (status: number, body: ErrorBody, headers: HeadersInit = {}): Response =>
  reply(status, body, headers);

/** A request that does not fit the API at all: a client defect, not a protocol answer. */
export const badRequest = (message: string): Response =>
  reply(400, { error: "invalid_request", message });

const STATUS_OF: Record<ErrorBody["error"], number> = {
  not_found: 404,
  not_in_trash: 404,
  no_such_route: 404,
  no_thumbnail: 404,
  already_exists: 409,
  folder_not_empty: 409,
  version_conflict: 412,
  forbidden: 403,
  incompatible_api_version: 400,
  cursor_expired: 410,
  too_large: 413,
  hash_mismatch: 400,
};

/** The refusal of a vault operation's error. */
export const refusal = (error: ErrorBody): Response => refuse(STATUS_OF[error.error], error);

/** The response for what a vault operation gave. */
export const answer = <T>(outcome: Outcome<T>, ok: (value: T) => Response): Response =>
  outcome._tag === "Ok" ? ok(outcome.value) : refusal(outcome.error);
