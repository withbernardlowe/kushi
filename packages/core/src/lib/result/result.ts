/** A successful outcome carrying a value. */
export class Ok<T> {
  readonly _tag = "Ok";
  constructor(readonly value: T) {}

  /** `yield* result` inside `gen` evaluates to the value. */
  // oxlint-disable-next-line require-yield -- an Ok never suspends `gen`; it only returns its value
  *[Symbol.iterator](): Generator<never, T, unknown> {
    return this.value;
  }
}

/** An expected failure carrying an error. */
export class Err<E> {
  readonly _tag = "Err";
  constructor(readonly error: E) {}

  /** `yield* result` inside `gen` hands the Err to `gen`, which stops there. */
  *[Symbol.iterator](): Generator<Err<E>, never, never> {
    // `gen` never resumes after an Err, so the resumed value is never produced.
    return yield this;
  }
}

/** The outcome of an operation that can fail in an expected way. */
export type Result<T, E> = Ok<T> | Err<E>;

export const ok = <T>(value: T): Ok<T> => new Ok(value);

export const err = <E>(error: E): Err<E> => new Err(error);

/** The outcome of an asynchronous operation that can fail in an expected way. */
export type AsyncResult<T, E> = Promise<Result<T, E>>;
