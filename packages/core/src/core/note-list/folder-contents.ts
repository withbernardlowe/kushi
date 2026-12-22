import { compareNames, folderOf, isInDotEntry, isNote, type NotePath } from "../vault/index.ts";
import { byLastModified, type NoteListFile, type Subfolder, subfoldersOf } from "./note-list.ts";

export type FolderContentsOptions = {
  /** Every file of the vault, in any order. */
  readonly files: readonly NoteListFile[];
  /** Every folder of the vault, in any order. */
  readonly folders: readonly NotePath[];
  /** The folder to look in. */
  readonly folder: NotePath;
  /** How many files to have at most, notes before the others; every file when undefined. */
  readonly limit?: number | undefined;
};

/** What is right in a folder, nothing further down. */
export type FolderContents = {
  /** In the file tree's order. */
  readonly subfolders: readonly Subfolder[];
  /** Last modified first; those whose time is not known last. */
  readonly notes: readonly NotePath[];
  /** The files that are not notes (images, PDFs), in the file tree's order. */
  readonly otherFiles: readonly NotePath[];
  /** How many files the limit left out. */
  readonly leftOut: { readonly notes: number; readonly otherFiles: number };
};

/**
 * What is in a folder, for finding the note next to the one open; undefined
 * when the vault has no such folder. Dot entries are left out, as in the
 * file tree and the note list.
 */
export const folderContents = ({
  files,
  folders,
  folder,
  limit = Number.POSITIVE_INFINITY,
}: FolderContentsOptions): FolderContents | undefined => {
  if (!folders.includes(folder)) return undefined;
  const here = files.filter(({ path }) => folderOf(path) === folder && !isInDotEntry(path));
  const notes = here
    .filter(({ path }) => isNote(path))
    .toSorted(byLastModified)
    .map(({ path }) => path);
  const otherFiles = here
    .map(({ path }) => path)
    .filter((path) => !isNote(path))
    .toSorted(compareNames);
  const listedNotes = notes.slice(0, limit);
  const listedOthers = otherFiles.slice(0, limit - listedNotes.length);
  return {
    subfolders: subfoldersOf(folders, folder),
    notes: listedNotes,
    otherFiles: listedOthers,
    leftOut: {
      notes: notes.length - listedNotes.length,
      otherFiles: otherFiles.length - listedOthers.length,
    },
  };
};
