import { field } from "../field.ts";

/** A conflict copy (衝突副本) made in the app, as part of the save or the sending that had to. */
export const conflictCopyMade = {
  /** The note that was changed elsewhere. */
  path: field.path,
  /** The copy beside it, which holds this device's changes. */
  copy: field.path,
};
