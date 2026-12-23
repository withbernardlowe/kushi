// An expected error, as the fields an event tells it in.
import { isRecord } from "../../lib/record/index.ts";
import { exceptionNameOf } from "./exceptions.ts";
import { type ErrorTag, errorTagOf } from "./field.ts";
import { FAILURE_CAUSES } from "./kinds/failure.ts";

export type Failure = {
  readonly error: ErrorTag | undefined;
  readonly cause?: (typeof FAILURE_CAUSES)[number];
};

const causeOf = (cause: unknown): (typeof FAILURE_CAUSES)[number] => {
  const tag = isRecord(cause) ? cause["_tag"] : undefined;
  return typeof tag === "string"
    ? (FAILURE_CAUSES.find((known) => known === tag) ?? "other")
    : exceptionNameOf(cause);
};

/**
 * `error` as events tell it: its tag and, for one that wraps what went wrong
 * (`VaultAccessFailed`), which that was when it is a known one. Never its
 * path or its message.
 */
export const failureOf = <Tag extends string>(
  error: { readonly _tag: Tag } & (string extends Tag ? never : unknown),
): Failure => ({
  error: errorTagOf(error),
  ...("cause" in error ? { cause: causeOf(error.cause) } : {}),
});
