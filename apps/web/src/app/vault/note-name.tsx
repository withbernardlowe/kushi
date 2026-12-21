import { nameOf, type NotePath, withoutNoteExtension } from "@kushi/core/core/vault/index.ts";

/**
 * The note name (GLOSSARY: 筆記名稱) at the top of the text column: the
 * note's file name without `.md`. It is not part of the note's text, so it
 * is never written to the file and undo does not reach it.
 */
export const NoteName = (props: { readonly path: NotePath }) => (
  <header className="note-name-column">
    <h1 className="note-name">{withoutNoteExtension(nameOf(props.path))}</h1>
  </header>
);
