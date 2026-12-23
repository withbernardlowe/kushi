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

/** The HTTP status the server failed with (5xx), when `error` is that. */
const statusOf = (error: unknown): Pick<Failure, "status"> =>
  error instanceof ServerFailed ? { status: error.status } : {};

/**
 * `error` as events tell it: its tag and, for one that wraps what went wrong
 * (`VaultAccessFailed`), which that was when it is a known one; and the
 * status of a server that failed. Never its path or its message.
 */
export const failureOf = <Tag extends string>(
  error: { readonly _tag: Tag } & (string extends Tag ? never : unknown),
): Failure => ({
  error: errorTagOf(error),
  ...statusOf(error),
  ...("cause" in error ? { cause: causeOf(error.cause), ...statusOf(error.cause) } : {}),
});
