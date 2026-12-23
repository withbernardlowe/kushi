import { field } from "../field.ts";
import { failureFields } from "./failure.ts";

/** Files dropped on the app imported (匯入), from when the person confirmed it. */
export const filesImported = {
  /** `partly`: some files did not come in. `failed`: none did, or the drop could not be read. */
  outcome: field.oneOf(["imported", "partly", "failed"]),
  /** Why the first file that did not come in did not. */
  ...failureFields,
  /** The folder they went into; none for the vault's root. */
  path: field.optional(field.path),
  /** How many files came in, did not, and were left alone as the vault has the same. */
  files: field.number,
  failed: field.number,
  skipped: field.number,
  /** The size of all the files that were to come in, in bytes. */
  bytes: field.number,
  durationMs: field.number,
};
