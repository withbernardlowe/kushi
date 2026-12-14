import type { NotePath } from "../../core/vault/index.ts";
import type { Replacement } from "../../editor/core/index.ts";

/** An editor on a note, as edits from outside it need it. */
export type OpenNote = {
  /** The editor's text, changes not yet written included. */
  readonly text: () => string;
  /** Makes the replacements given for the editor's text there (`EditorView.replace`). */
  readonly replace: (replacementsFor: (text: string) => readonly Replacement[]) => void;
};

/**
 * The notes open in an editor, by path, so an edit Kushi makes to a note
 * from outside its editor (links a move rewrote) goes through the editor:
 * writing the file under it would have the next save keep both versions.
 */
export type OpenNotes = {
  /** Adds the editor on the note at `path`. Returns a function that removes it. */
  readonly add: (path: NotePath, note: OpenNote) => () => void;
  /** The editor on the note at `path`, if one is open. */
  readonly get: (path: NotePath) => OpenNote | undefined;
};

export const createOpenNotes = (): OpenNotes => {
  const notes = new Map<NotePath, OpenNote>();
  return {
    add: (path, note) => {
      notes.set(path, note);
      return () => {
        if (notes.get(path) === note) notes.delete(path);
      };
    },
    get: (path) => notes.get(path),
  };
};
