import { field } from "../field.ts";
import { failureFields } from "./failure.ts";

/**
 * Changes typed in a note written, or not. On a server that cannot be
 * reached, they are saved once they wait to be sent (`PendingSent`). A save
 * with nothing to write is not told.
 */
export const noteSaved = {
  /** `kept-both`: changed elsewhere meanwhile, so the changes went to a conflict copy (`ConflictCopyMade`). */
  outcome: field.oneOf(["saved", "kept-both", "failed"]),
  ...failureFields,
  /** The note, with the size of what was written, in bytes. */
  path: field.path,
  /** How many files were written. */
  files: field.number,
  /** Whether the note was gone, and put back where it was (存回原處). */
  putBack: field.boolean,
  durationMs: field.number,
};
