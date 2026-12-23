import { field } from "../field.ts";

/**
 * The names of exceptions that are told: the language's, the browser's and
 * Kushi's own. A name can be any text, so another one is told as "other".
 */
export const EXCEPTION_NAMES = [
  "Error",
  "AggregateError",
  "EvalError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
  /** A defect of Kushi's own (`panic`). */
  "Panic",
  // DOMException's.
  "AbortError",
  "ConstraintError",
  "DataCloneError",
  "DataError",
  "EncodingError",
  "HierarchyRequestError",
  "IndexSizeError",
  "InvalidAccessError",
  "InvalidCharacterError",
  "InvalidModificationError",
  "InvalidNodeTypeError",
  "InvalidStateError",
  "NetworkError",
  "NoModificationAllowedError",
  "NotAllowedError",
  "NotFoundError",
  "NotReadableError",
  "NotSupportedError",
  "OperationError",
  "QuotaExceededError",
  "ReadOnlyError",
  "SecurityError",
  "TimeoutError",
  "TransactionInactiveError",
  "TypeMismatchError",
  "UnknownError",
  "VersionError",
  "other",
  /** What was thrown is no error at all. */
  "not-an-error",
] as const;

/** Where an exception came to light. */
export const EXCEPTION_SOURCES = ["error", "unhandledrejection", "react"] as const;

/**
 * An exception nothing caught. Its message is never told, as it may hold a
 * path or content. The first is an event of its own; the same one again soon
 * after only counts, in one more event for all of them (`times`).
 */
export const uncaughtException = {
  from: field.oneOf(EXCEPTION_SOURCES),
  name: field.oneOf(EXCEPTION_NAMES),
  /** Where it was thrown; none when that is not known. */
  stack: field.optional(field.stack),
  /** How many times it happened, beside those other events tell of. */
  times: field.number,
};
