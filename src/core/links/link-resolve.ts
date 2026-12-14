import { nameOf, type NotePath } from "../vault/index.ts";
import type { VaultFiles } from "./vault-files.ts";

/**
 * The file an internal link or an embed written in the note at `from`
 * points to, or undefined when no file of `files` is there (ADR 0007).
 * `destination` is what is written between `[[` and `]]`, without a
 * heading or a display text. The reverse of `linkTextOf`.
 */
export const resolveLink = (
  files: VaultFiles,
  _from: NotePath,
  destination: string,
): NotePath | undefined => files.targets.find(({ path }) => nameOf(path) === destination)?.path;
