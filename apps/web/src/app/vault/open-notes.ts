import type { NotePath } from "@kushi/core/core/vault/index.ts";
import type { Replacement } from "@kushi/core/editor/core/index.ts";

/** An editor on a note, as edits from outside it need it. */
export type OpenNote = {
  /** The editor's text, changes not yet written included. */
  readonly text: () => string;
  /** Makes the replacements given for the editor's text there (`EditorView.replace`). */
  readonly replace: (replacementsFor: (text: string) => readonly Replacement[]) => void;
  /**
   * Stops writing the note, for its file to move: resolves once the write
   * in progress, if any, has ended, to a function that starts writing
   * again, changes made meanwhile included. Until then they wait.
   */
  readonly hold: () => Promise<() => void>;
  /** The note's file moved to `path`: its changes are written there from now on. */
  readonly movedTo: (path: NotePath) => void;
  /** Focuses the editor, the caret at the note's start. */
  readonly focusAtStart: () => void;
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
  /**
   * Focuses the editor on the note at `path`, the caret at its start, once
   * it is added: a note just created, about to open. Only the last asked
   * for, and only until an editor on another note is added after it.
   */
  readonly focusOnceOpen: (path: NotePath) => void;
};

export const createOpenNotes = (): OpenNotes => {
  const notes = new Map<NotePath, OpenNote>();
  let toFocus: NotePath | undefined;
  /** Whether the editor on `toFocus` was focused yet. */
  let focused = false;
  return {
    add: (path, note) => {
      notes.set(path, note);
      // Kept until another note opens after it: React's strict mode adds the same editor twice.
      if (path === toFocus) {
        focused = true;
        note.focusAtStart();
      } else if (focused) {
        toFocus = undefined;
      }
      return () => {
        if (notes.get(path) === note) notes.delete(path);
      };
    },
    get: (path) => notes.get(path),
    focusOnceOpen: (path) => {
      toFocus = path;
      focused = false;
    },
  };
};
