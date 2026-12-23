import { field } from "../field.ts";
import { EXCEPTION_NAMES } from "./uncaught-exception.ts";

/** What lies under an expected error that only says something failed: another error's tag, or an exception's name. */
export const FAILURE_CAUSES = [
  "ServerUnreachable",
  "ServerFailed",
  "Unauthenticated",
  "Forbidden",
  "IncompatibleApiVersion",
  "TooLarge",
  "NotUtf8",
  /** The vault knows it is offline, and what was asked needs the server. */
  "Offline",
  /** A Local Copy's: not synced to the server yet; a name this computer cannot use. */
  "NotOnServer",
  "CannotTakeName",
  ...EXCEPTION_NAMES,
] as const;

/** Why something failed (`failureOf`); none when it did not. */
export const failureFields = {
  error: field.optional(field.errorTag),
  cause: field.optional(field.oneOf(FAILURE_CAUSES)),
  /** The HTTP status of a ServerFailed, the error itself or its cause: a 500 and a 503 differ. */
  status: field.optional(field.number),
};
