// An expected error, as the fields an event tells it in.
import { isRecord } from "../../lib/record/index.ts";
import { ServerFailed } from "../protocol.ts";
import { exceptionNameOf } from "./exceptions.ts";
import { type ErrorTag, errorTagOf } from "./field.ts";
import { FAILURE_CAUSES } from "./kinds/failure.ts";

export type Failure = {
  readonly error: ErrorTag | undefined;
  readonly cause?: (typeof FAILURE_CAUSES)[number];
  readonly status?: number;
};

const causeOf = (cause: unknown): (typeof FAILURE_CAUSES)[number] => {
  const tag = isRecord(cause) ? cause["_tag"] : undefined;
  return typeof tag === "string"
    ? (FAILURE_CAUSES.find((known) => known === tag) ?? "other")
    : exceptionNameOf(cause);
};

/** The HTTP status `error` tells, as the server's failing (5xx) and its refusals do. */
const statusOf = (error: object): Pick<Failure, "status"> =>
  "status" in error && typeof error.status === "number" ? { status: error.status } : {};

/** The status of what lies under an error: only when the server failed, as that may be anything. */
const statusUnder = (cause: unknown): Pick<Failure, "status"> =>
  cause instanceof ServerFailed ? { status: cause.status } : {};

/**
 * `error` as events tell it: its tag and, for one that wraps what went wrong
 * (`VaultAccessFailed`), which that was when it is a known one; and the
 * HTTP status of a server's answer. Never its path or its message.
 */
export const failureOf = <Tag extends string>(
  error: { readonly _tag: Tag } & (string extends Tag ? never : unknown),
): Failure => ({
  error: errorTagOf(error),
  ...statusOf(error),
  ...("cause" in error ? { cause: causeOf(error.cause), ...statusUnder(error.cause) } : {}),
});
