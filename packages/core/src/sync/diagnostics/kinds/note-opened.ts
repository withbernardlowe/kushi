import { field } from "../field.ts";
import { failureFields } from "./failure.ts";

/** Where a note's text was read from. `waiting`: from the changes not sent to the server yet. */
export const NOTE_SOURCES = ["server", "cache", "waiting", "folder"] as const;

/** A note opened in the editor, from going to its address until it is on the screen. */
export const noteOpened = {
  /**
   * `left`: the person went elsewhere before it was there. `moved`: Kushi
   * had moved it, and its new address opens next.
   */
  outcome: field.oneOf(["opened", "left", "moved", "failed"]),
  ...failureFields,
  /** The note, with its size in bytes once read; none for an address that names no note. */
  path: field.optional(field.path),
  from: field.optional(field.oneOf(NOTE_SOURCES)),
  durationMs: field.number,
  /**
   * Writing the changes of the notes being left, then reading it, then showing
   * it: making the editor, and the browser's first layout and paint with it.
   * It can be typed in a little before that ends.
   */
  steps: field.optional(field.steps(["save", "read", "render"])),
};
