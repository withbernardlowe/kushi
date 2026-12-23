import { field } from "../field.ts";
import { failureFields } from "./failure.ts";

/** A file or a folder renamed or moved in the app, the links to it rewritten. */
export const entryMoved = {
  /** `rename`: it stayed in its folder. */
  how: field.oneOf(["rename", "move"]),
  /** `partly`: a folder's move stopped partway, for `error`. */
  outcome: field.oneOf(["moved", "partly", "failed"]),
  ...failureFields,
  /** Where it was, and where it goes. */
  path: field.path,
  to: field.path,
  /** How many files it was to move, and how many it did. */
  planned: field.number,
  files: field.number,
  /** How many notes had their links rewritten, and how many could not. */
  rewritten: field.number,
  notRewritten: field.number,
  /** The file a folder's move stopped at. */
  stoppedAt: field.optional(field.path),
  durationMs: field.number,
  /** Writing what was typed, then the move with the links. */
  steps: field.optional(field.steps(["save", "move"])),
};
