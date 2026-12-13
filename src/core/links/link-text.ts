import { nameOf, type NotePath, withoutNoteExtension } from "../vault/index.ts";
import type { VaultFiles } from "./vault-files.ts";

/**
 * What goes between `[[` and `]]` to link to the file at `path`, as
 * Obsidian writes it by default (shortest form): a note without `.md`,
 * other files with their extension. `files` is the vault the link is in,
 * which decides how much of the path a name shared by several files needs.
 */
export const linkTextOf = (_files: VaultFiles, path: NotePath): string =>
  // Names shared by several files are not told apart yet: every link is the name alone.
  withoutNoteExtension(nameOf(path));
