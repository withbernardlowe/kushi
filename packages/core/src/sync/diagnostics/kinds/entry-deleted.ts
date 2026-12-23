import { field } from "../field.ts";
import { failureFields } from "./failure.ts";

/** A file or a folder deleted in the app, into the trash (垃圾桶). */
export const entryDeleted = {
  /** `partly`: some of a folder is still there, for `error`. `gone`: it was not there any more. */
  outcome: field.oneOf(["deleted", "partly", "gone", "failed"]),
  ...failureFields,
  path: field.path,
  /** How many files went to the trash. */
  files: field.number,
  /** What a folder's deletion stopped at. */
  stoppedAt: field.optional(field.path),
  durationMs: field.number,
  /** Writing what was typed, then the deletion. */
  steps: field.optional(field.steps(["save", "delete"])),
};
