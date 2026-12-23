import { field } from "../field.ts";

/**
 * A problem marker (問題標記): the person said that something was wrong just
 * now (標記問題…). What went on around it is in the other events.
 */
export const problemMarker = {
  /** What the person was shown, to look it up by. */
  code: field.markerCode,
  /** What the person wrote, as they wrote it: the only free text in the Diagnostic Log. */
  words: field.optional(field.words),
};
