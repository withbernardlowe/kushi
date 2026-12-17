import { ok, type AsyncResult, type Err, type Result } from "./result.ts";

type ErrorOf<Y> = Y extends Err<infer E> ? E : never;

/**
 * Chain fallible steps in a straight line, like `Effect.gen`:
 *
 *     gen(function* () {
 *       const text = yield* readNote(path);
 *       const note = yield* parseNote(text);
 *       return note.title;
 *     });
 *
 * `yield*` on an Ok evaluates to its value; on an Err the whole block stops
 * and returns that Err. The error type is the union of every yielded error.
 *
 * With an async generator, write `yield* await` on each `AsyncResult`;
 * `gen` then returns an `AsyncResult`.
 */
export function gen<Y extends Err<unknown>, T>(
  body: () => Generator<Y, T, unknown>,
): Result<T, ErrorOf<Y>>;
export function gen<Y extends Err<unknown>, T>(
  body: () => AsyncGenerator<Y, T, unknown>,
): AsyncResult<T, ErrorOf<Y>>;
export function gen(
  body: () =>
    | Generator<Err<unknown>, unknown, unknown>
    | AsyncGenerator<Err<unknown>, unknown, unknown>,
): Result<unknown, unknown> | AsyncResult<unknown, unknown> {
  // An Ok never yields and an Err yields exactly once, so one step decides the outcome.
  // At an Err, `return()` closes the generator so its `finally` blocks still run.
  const iterator = body();
  if (Symbol.asyncIterator in iterator) {
    return iterator.next().then(async (step) => {
      if (step.done !== true) await iterator.return(undefined);
      return settle(step);
    });
  }
  const step = iterator.next();
  if (step.done !== true) iterator.return(undefined);
  return settle(step);
}

const settle = (step: IteratorResult<Err<unknown>, unknown>): Result<unknown, unknown> =>
  step.done === true ? ok(step.value) : step.value;
