import { field } from "../field.ts";

/**
 * The app started: from the page beginning to load until one can type, or
 * until there is something to choose from. Once per page.
 */
export const appStarted = {
  /**
   * `ready`; `vault-list`, where the person chooses a vault, so there is no
   * more to time; `left`, when the person opened another note than the one
   * the address named before it was there; or what could not be had.
   */
  outcome: field.oneOf(["ready", "vault-list", "left", "list-failed", "note-failed"]),
  durationMs: field.number,
  /**
   * `code`: until the app's code runs. `vault`: opening the vault. Then
   * `list` and `note`, both counted from there as they go on at the same
   * time: listing its files, and opening the note the address names, which
   * is left out when it names none.
   */
  steps: field.optional(field.steps(["code", "vault", "list", "note"])),
};
