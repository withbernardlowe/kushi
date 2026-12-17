import { Panic } from "./defect.ts";
import { err, ok, type AsyncResult, type Err, type Result } from "./result.ts";

// `tryCatch` and `fromPromise` are the only places a `try/catch` may appear.
// They turn exceptions from the outside world (browser APIs, third-party
// libraries) into expected errors. A `Panic` is a defect, so it keeps
// propagating unchanged instead of being mapped.

/** Map a caught exception to an expected error, letting a Panic keep propagating. */
const toErr = <E>(cause: unknown, onError: (cause: unknown) => E): Err<E> => {
  // oxlint-disable-next-line kushi/no-throw -- a Panic must keep propagating unchanged
  if (cause instanceof Panic) throw cause;
  return err(onError(cause));
};

/** Call code that may throw and turn the exception into an expected error. */
export const tryCatch = <T, E>(run: () => T, onThrow: (cause: unknown) => E): Result<T, E> => {
  try {
    return ok(run());
  } catch (cause) {
    return toErr(cause, onThrow);
  }
};

/**
 * Await a promise that may reject and turn the rejection into an expected
 * error. Pass a thunk to also catch a synchronous throw before the promise
 * exists.
 */
export const fromPromise = async <T, E>(
  source: PromiseLike<T> | (() => T | PromiseLike<T>),
  onReject: (cause: unknown) => E,
): AsyncResult<T, E> => {
  try {
    return ok(await (typeof source === "function" ? source() : source));
  } catch (cause) {
    return toErr(cause, onReject);
  }
};
