/**
 * A defect: something that only happens when the program has a bug. Never
 * caught by `tryCatch` / `fromPromise`, never part of a `Result` type.
 */
export class Panic extends Error {
  override readonly name = "Panic";
}

/** Raise a defect. Use for broken invariants, never for expected errors. */
export const panic = (message: string, cause?: unknown): never => {
  throw new Panic(message, cause === undefined ? undefined : { cause });
};

/** What a value is, for a message that may end up in a log: of an object only its `_tag`. */
const told = (value: unknown): string =>
  typeof value !== "object" || value === null
    ? JSON.stringify(value)
    : `an object${"_tag" in value ? ` tagged ${JSON.stringify(value._tag)}` : ""}`;

/**
 * Mark a branch the types prove cannot run, typically the `default` of an
 * exhaustive `switch`. Passing anything but `never` is a compile error.
 */
export const unreachable = (value: never): never =>
  panic(`Unreachable code reached with value: ${told(value)}`);
