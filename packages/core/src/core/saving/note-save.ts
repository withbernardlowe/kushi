import { type AsyncResult, err, gen, match, ok, panic } from "../../lib/result/index.ts";
import { nameOf, type NotePath, parseNotePath } from "../vault/note-path.ts";
import {
  type FileNotFound,
  type FileVersion,
  type NoteFile,
  type NoteTooLarge,
  type Vault,
  VaultAccessFailed,
  type WrittenVersion,
} from "../vault/vault.ts";
import { conflictCopyName } from "./conflict-copy.ts";

const BOM = "﻿";

/**
 * What Kushi last read from or wrote to a note's file: the text (without
 * its BOM), whether the file starts with a BOM, and the file's version.
 * The next write is based on it.
 */
export type SavedNote = {
  readonly path: NotePath;
  readonly bom: boolean;
  readonly text: string;
  readonly version: FileVersion;
};

/**
 * A note read from its file, ready for the editor: the text to edit and
 * what the file holds. The BOM stays out of the editor, so the caret can
 * never land in front of it, and goes back in when the note is written.
 */
export const openForEditing = (
  path: NotePath,
  file: NoteFile,
): { readonly text: string; readonly saved: SavedNote } => {
  const bom = file.text.startsWith(BOM);
  const text = bom ? file.text.slice(BOM.length) : file.text;
  return { text, saved: { path, bom, text, version: file.version } };
};

/** Whether to write the editor's text, and the file's text if so. */
export type SaveDecision =
  | { readonly _tag: "Unchanged" }
  | { readonly _tag: "Write"; readonly text: string };

/** The editor's `text` as the file holds it: with the file's BOM back in front. */
const asFileText = (saved: SavedNote, text: string): string => (saved.bom ? BOM + text : text);

/** Writes only text that differs from what the file holds, with the file's BOM back in front. */
export const decideSave = (saved: SavedNote, text: string): SaveDecision =>
  text === saved.text ? { _tag: "Unchanged" } : { _tag: "Write", text: asFileText(saved, text) };

/** What a save did. */
export type SaveOutcome =
  /**
   * The editor's text is in the file now, or it already was. `modifiedAt`:
   * the modification time the write gave it, when the vault said.
   */
  | {
      readonly _tag: "Saved";
      readonly saved: SavedNote;
      readonly modifiedAt?: number | undefined;
    }
  /**
   * The file had changed outside Kushi. The note keeps the outside version,
   * which `saved` now holds and the editor should show; the editor's text
   * went to a new conflict copy (GLOSSARY: 衝突副本) beside it, which `copy`
   * holds, so text typed since can still be saved there.
   */
  | { readonly _tag: "KeptBoth"; readonly saved: SavedNote; readonly copy: SavedNote };

/** The editor's `text` was written over `saved`, as `written`. */
const savedAs = (
  saved: SavedNote,
  text: string,
  { token, modifiedAt }: WrittenVersion,
): SaveOutcome => ({
  _tag: "Saved",
  saved: { ...saved, text, version: { token } },
  modifiedAt,
});

/** Nothing was saved: the note is gone, too large for the vault, or the vault refused or failed. */
export type SaveError = FileNotFound | NoteTooLarge | VaultAccessFailed;

/** The path of a file named `name` in the same folder as `path`. */
const besides = (path: NotePath, name: string): NotePath => {
  const folder = path.slice(0, path.lastIndexOf("/") + 1);
  return match(parseNotePath(folder + name), {
    Ok: ({ value }) => value,
    Err: () => panic(`"${name}" cannot go beside "${path}"`),
  });
};

/** Creates a conflict copy of the note at `path` holding `text`, under a name not yet taken. */
const createConflictCopy = async (
  vault: Vault,
  path: NotePath,
  text: string,
  at: Date,
): AsyncResult<{ readonly path: NotePath; readonly version: FileVersion }, SaveError> => {
  const taken = new Set<string>();
  for (;;) {
    const copy = besides(path, conflictCopyName(nameOf(path), at, taken));
    const created = await vault.createNote(copy, text, { conflictOf: path });
    if (created._tag === "Ok") return ok({ path: copy, version: created.value });
    if (created.error._tag !== "AlreadyExists") return err(created.error);
    taken.add(nameOf(copy));
  }
};

/** The note as it is now, for the editor; a file no longer text is a failed read. */
const reread = async (vault: Vault, path: NotePath): AsyncResult<SavedNote, SaveError> =>
  match(await vault.readNote(path), {
    Ok: ({ value }) => ok(openForEditing(path, value).saved),
    Err: ({ error }) =>
      match(error, {
        FileNotFound: (missing) => err(missing),
        NotUtf8: (notText) => err(new VaultAccessFailed(notText)),
        VaultAccessFailed: (failed) => err(failed),
      }),
  });

/**
 * The file changed outside Kushi since `saved`: keeps both, the note with
 * the outside version and a new conflict copy with the editor's `text`
 * (`fileText` is that text as the file holds it).
 */
const keepBoth = (vault: Vault, saved: SavedNote, text: string, fileText: string, at: Date) =>
  gen(async function* () {
    const outside = yield* await reread(vault, saved.path);
    const copy = yield* await createConflictCopy(vault, saved.path, fileText, at);
    return { _tag: "KeptBoth" as const, saved: outside, copy: { ...saved, ...copy, text } };
  });

/**
 * Saves the editor's `text` over `saved`: writes it if it changed, based on
 * the version last seen. A file changed outside Kushi is never written
 * over: both versions are kept, the editor's in a conflict copy named after
 * `at`, the local time of the save.
 */
export const saveNote = async (
  vault: Vault,
  saved: SavedNote,
  text: string,
  at: Date,
): AsyncResult<SaveOutcome, SaveError> => {
  const decision = decideSave(saved, text);
  if (decision._tag === "Unchanged") return ok({ _tag: "Saved", saved });
  const written = await vault.writeNote(saved.path, decision.text, saved.version);
  return match(written, {
    Ok: async ({ value }): AsyncResult<SaveOutcome, SaveError> => ok(savedAs(saved, text, value)),
    Err: async ({ error }): AsyncResult<SaveOutcome, SaveError> =>
      match(error, {
        ChangedOutside: () => keepBoth(vault, saved, text, decision.text, at),
        FileNotFound: async (missing) => err(missing),
        NoteTooLarge: async (tooLarge) => err(tooLarge),
        VaultAccessFailed: async (failed) => err(failed),
      }),
  });
};

/**
 * Puts the note `saved` was read from back at its path, holding the
 * editor's `text`, after it was deleted or moved outside Kushi (存回原處),
 * with the folders it was in. When something is at that path again, it is
 * never written over: both are kept as when the file changed outside Kushi.
 */
export const restoreNote = async (
  vault: Vault,
  saved: SavedNote,
  text: string,
  at: Date,
): AsyncResult<SaveOutcome, SaveError> => {
  const fileText = asFileText(saved, text);
  return match(await vault.createNote(saved.path, fileText), {
    Ok: async ({ value }): AsyncResult<SaveOutcome, SaveError> => ok(savedAs(saved, text, value)),
    Err: async ({ error }): AsyncResult<SaveOutcome, SaveError> =>
      match(error, {
        AlreadyExists: () => keepBoth(vault, saved, text, fileText, at),
        FileNotFound: async (inTheWay) => err(inTheWay),
        VaultAccessFailed: async (failed) => err(failed),
      }),
  });
};
