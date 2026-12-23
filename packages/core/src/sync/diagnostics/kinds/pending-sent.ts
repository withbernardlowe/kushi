import { field } from "../field.ts";
import { failureFields } from "./failure.ts";

/** The changes waiting to be sent to the server (待送清單) sent, until none was left or one could not be. */
export const pendingSent = {
  /** `stopped`: the first change left could not be sent, for `error`; it and the rest still wait. */
  outcome: field.oneOf(["sent", "stopped"]),
  ...failureFields,
  /** How many waited as it began, how many were sent, and how many still wait. */
  waiting: field.number,
  sent: field.number,
  /**
   * How many the server did not take, and are not tried again: a file
   * deleted here that another device changed stays there.
   */
  refused: field.number,
  left: field.number,
  /** How many of those sent became a conflict copy (`ConflictCopyMade`). */
  conflictCopies: field.number,
  /** The file or folder of the change it stopped at. */
  stoppedAt: field.optional(field.path),
  durationMs: field.number,
};
