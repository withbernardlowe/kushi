import { childPath } from "../vault/note-path.ts";

/**
 * Where a vault keeps its tasks. `Vault.listTree` skips dot entries, so the file is
 * read and written by this fixed path, never found through a listing.
 */
export const taskStorePath = childPath(childPath(undefined, ".kushi"), "tasks.json");
