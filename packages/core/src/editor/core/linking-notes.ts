import type { VaultFiles } from "../../core/links/index.ts";
import type { NotePath } from "../../core/vault/index.ts";
import { linksIn, type NoteToCheck, targetOf, withoutBom } from "./link-sources.ts";
import { parseNoteText } from "./note-text.ts";

/**
 * The notes of `notes` that link to any of the files at `targets`, in the
 * order given: `[[ ]]`, `![[ ]]`, and standard Markdown links and images,
 * as `rewriteLinks` reads and resolves them. A note at one of `targets`
 * does not count, so neither do a note's links to itself nor those between
 * the notes of a folder whose files are `targets`.
 */
export const notesLinkingTo = (
  files: VaultFiles,
  notes: Iterable<NoteToCheck>,
  targets: ReadonlySet<NotePath>,
): NotePath[] => {
  const linking: NotePath[] = [];
  for (const { path, text } of notes) {
    if (targets.has(path)) continue;
    const links = linksIn(parseNoteText(withoutBom(text)));
    const pointsToTarget = links.some((link) => {
      const target = targetOf(files, path, link);
      return target !== undefined && targets.has(target);
    });
    if (pointsToTarget) linking.push(path);
  }
  return linking;
};
