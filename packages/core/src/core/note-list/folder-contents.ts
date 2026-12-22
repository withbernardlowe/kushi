import { compareNames, folderOf, isInDotEntry, isNote, type NotePath } from "../vault/index.ts";
import { byLastModified, type NoteListFile, type Subfolder, subfoldersOf } from "./note-list.ts";

export type FolderContentsOptions = {
  /** Every file of the vault, in any order. */
  readonly files: readonly NoteListFile[];
  /** Every folder of the vault, in any order. */
  readonly folders: readonly NotePath[];
  /** The folder to look in. */
  readonly folder: NotePath;
};

/** What is right in a folder, nothing further down. */
export type FolderContents = {
  /** In the file tree's order. */
  readonly subfolders: readonly Subfolder[];
  /** Last modified first; those whose time is not known last. */
  readonly notes: readonly NotePath[];
  /** The files that are not notes (images, PDFs), in the file tree's order. */
  readonly otherFiles: readonly NotePath[];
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
}: FolderContentsOptions): FolderContents | undefined => {
  if (!folders.includes(folder)) return undefined;
  const here = files.filter(({ path }) => folderOf(path) === folder && !isInDotEntry(path));
  return {
    subfolders: subfoldersOf(folders, folder),
    notes: here
      .filter(({ path }) => isNote(path))
      .toSorted(byLastModified)
      .map(({ path }) => path),
    otherFiles: here
      .map(({ path }) => path)
      .filter((path) => !isNote(path))
      .toSorted(compareNames),
  };
};
