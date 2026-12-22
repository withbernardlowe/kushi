import type { SavedNote } from "@kushi/core/core/saving/index.ts";
import type { NotePath } from "@kushi/core/core/vault/index.ts";
import type { Replacement } from "@kushi/core/editor/core/index.ts";

/** An editor on a note, as edits from outside it need it. */
export type OpenNote = {
  /** The editor's text, changes not yet written included. */
  readonly text: () => string;
  /** Makes the link rewrites of a move, given for the editor's text, there (`EditorView.replace`): saving them alone is no modification (修改). */
  readonly rewriteLinks: (replacementsFor: (text: string) => readonly Replacement[]) => void;
  /**
   * Stops writing the note, for its file to move: resolves once the write
   * in progress, if any, has ended, to a function that starts writing
   * again, changes made meanwhile included. Until then they wait.
   */
  readonly hold: () => Promise<() => void>;
  /** The note's file moved to `path`: its changes are written there from now on. */
  readonly movedTo: (path: NotePath) => void;
  /** Whether it has changes not yet written, or being written. */
  readonly pending: () => boolean;
  /**
   * The note's file went to the trash, every change with it: nothing more
   * is typed or written, and no notice about it stays.
   */
  readonly deleted: () => void;
  /** Focuses the editor, the caret at the note's start. */
  readonly focusAtStart: () => void;
};

/**
 * The changes of a note closed before they could be written (over the
 * vault's size limit), for the next editor on it to start from.
 */
export type Unwritten = {
  readonly text: string;
  /** The note as last written, which the changes are based on. */
  readonly saved: SavedNote;
  /** Stops the closed note's own attempts to write them: the next editor writes them now. */
  readonly release: () => void;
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
  /**
   * Edits the note name of the note at `path`, all of it selected: at once
   * while it is on screen (改名 from ⋯ or the command palette), or else once
   * it is added (a note just created, to be named). Only the last asked for
   * waits.
   */
  readonly editName: (path: NotePath) => void;
  /**
   * Adds the note name on screen for the note at `path`: `edit` puts it in
   * editing, for `editName`; called now if that was asked for before.
   * Returns a function that removes it.
   */
  readonly addNameEditor: (path: NotePath, edit: () => void) => () => void;
  /** Keeps the changes of the note at `path`, closed before they could be written. */
  readonly keepUnwritten: (path: NotePath, changes: Unwritten) => void;
  /** Forgets `changes`, written after all, unless others were kept for `path` since. */
  readonly forgetUnwritten: (path: NotePath, changes: Unwritten) => void;
  /** Whether changes are kept for the note at `path`. */
  readonly hasUnwritten: (path: NotePath) => boolean;
  /** The changes kept for the note at `path`, if any, no longer kept. */
  readonly takeUnwritten: (path: NotePath) => Unwritten | undefined;
};

export const createOpenNotes = (): OpenNotes => {
  const notes = new Map<NotePath, OpenNote>();
  const unwritten = new Map<NotePath, Unwritten>();
  let toFocus: NotePath | undefined;
  const names = new Map<NotePath, () => void>();
  let nameToEdit: NotePath | undefined;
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
    editName: (path) => {
      const edit = names.get(path);
      nameToEdit = edit === undefined ? path : undefined;
      edit?.();
    },
    addNameEditor: (path, edit) => {
      names.set(path, edit);
      if (nameToEdit === path) {
        nameToEdit = undefined;
        edit();
      }
      return () => {
        if (names.get(path) === edit) names.delete(path);
      };
    },
    keepUnwritten: (path, changes) => {
      unwritten.set(path, changes);
    },
    forgetUnwritten: (path, changes) => {
      if (unwritten.get(path) === changes) unwritten.delete(path);
    },
    hasUnwritten: (path) => unwritten.has(path),
    takeUnwritten: (path) => {
      const changes = unwritten.get(path);
      unwritten.delete(path);
      return changes;
    },
  };
};
