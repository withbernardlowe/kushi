import type { AsyncResult } from "../../lib/result/index.ts";
import type { NotePath } from "./note-path.ts";

/** A file in the vault, a note or not. */
export type VaultFile = {
  readonly kind: "file";
  readonly name: string;
  readonly path: NotePath;
  /**
   * When the file's content was last modified (修改時間), in milliseconds
   * since the epoch; moving or renaming it keeps the time. Not for telling
   * versions apart, which `FileVersion` does. Absent when the vault does not
   * know it (a Kushi server from before it kept the time).
   */
  readonly modifiedAt?: number;
  /**
   * The version `readNote` and `readVersion` would give now, so what was
   * read before can be told from what is there. Absent when it could not be
   * found out (a file another program has locked).
   */
  readonly version?: FileVersion;
};

/** A folder in the vault, with everything inside it. */
export type VaultFolder = {
  readonly kind: "folder";
  readonly name: string;
  readonly path: NotePath;
  readonly children: readonly VaultEntry[];
};

export type VaultEntry = VaultFile | VaultFolder;

/**
 * Which version of a file was read. What the token holds is up to the
 * adapter (a modification time and size, a server's version number); Kushi
 * only compares two versions, so a later write can tell whether the file
 * was changed outside Kushi since.
 */
export type FileVersion = {
  readonly token: string;
};

/**
 * The version a write gave a file and, when the vault says, the
 * modification time (修改時間) it gave it, by the vault's own clock.
 */
export type WrittenVersion = FileVersion & { readonly modifiedAt?: number };

/** Whether two versions are the same version of a file. */
export const sameVersion = (a: FileVersion, b: FileVersion): boolean => a.token === b.token;

/** A note as read: its text, byte for byte (a BOM stays as U+FEFF), and its version. */
export type NoteFile = {
  readonly text: string;
  readonly version: FileVersion;
};

/** Nothing at that path, or a folder where a file was expected. */
export class FileNotFound {
  readonly _tag = "FileNotFound";
  constructor(readonly path: NotePath) {}
}

/** The file is not valid UTF-8, so it cannot be opened as text. */
export class NotUtf8 {
  readonly _tag = "NotUtf8";
  constructor(readonly path: NotePath) {}
}

/** The storage refused or failed: permission taken back, an I/O error. */
export class VaultAccessFailed {
  readonly _tag = "VaultAccessFailed";
  constructor(readonly cause: unknown) {}
}

/**
 * The file is not the version a write was based on: something outside
 * Kushi changed it since Kushi last read or wrote it.
 */
export class ChangedOutside {
  readonly _tag = "ChangedOutside";
  constructor(readonly path: NotePath) {}
}

/**
 * The note is larger than the vault takes (`limit`, in bytes of UTF-8):
 * a Kushi server holds a note to 1.5 MB. Nothing was written.
 */
export class NoteTooLarge {
  readonly _tag = "NoteTooLarge";
  constructor(
    readonly path: NotePath,
    readonly limit: number,
  ) {}
}

/**
 * The file is larger than the vault takes (`limit`, in bytes): a Kushi
 * server holds a note to 1.5 MB and any other file to 100 MB. Nothing was
 * created.
 */
export class FileTooLarge {
  readonly _tag = "FileTooLarge";
  constructor(
    readonly path: NotePath,
    readonly limit: number,
  ) {}
}

/** Something is already at the path a new note or a moved file was to go to. */
export class AlreadyExists {
  readonly _tag = "AlreadyExists";
  constructor(readonly path: NotePath) {}
}

/** A folder was to be removed only if empty, and something is in it. */
export class FolderNotEmpty {
  readonly _tag = "FolderNotEmpty";
  constructor(readonly path: NotePath) {}
}

export type ListTreeError = VaultAccessFailed;
export type ReadNoteError = FileNotFound | NotUtf8 | VaultAccessFailed;
export type ReadBytesError = FileNotFound | VaultAccessFailed;
/** NoteTooLarge: the vault does not take a note that large. */
export type WriteNoteError = ChangedOutside | FileNotFound | NoteTooLarge | VaultAccessFailed;
/** FileNotFound: a file stands where one of the folders above the note should be. */
export type CreateNoteError = AlreadyExists | FileNotFound | VaultAccessFailed;

/** How a note is created. */
export type CreateNoteOptions = {
  /** The note is a conflict copy (衝突副本) of the note at this path. */
  readonly conflictOf?: NotePath;
};
/** FileTooLarge: the vault does not take a file that large. */
export type CreateFileError = CreateNoteError | FileTooLarge;
export type ReadVersionError = FileNotFound | VaultAccessFailed;
/**
 * AlreadyExists: something is at the destination. FileNotFound: nothing is
 * at the source, or a file stands where a folder above the destination
 * should be. ChangedOutside: the source is not the version expected.
 */
export type MoveFileError = AlreadyExists | ChangedOutside | FileNotFound | VaultAccessFailed;
/** FileNotFound: a file stands where one of the folders above should be. */
export type CreateFolderError = AlreadyExists | FileNotFound | VaultAccessFailed;
/** FileNotFound: no folder is at the path, nothing or a file. */
export type RemoveEmptyFolderError = FolderNotEmpty | FileNotFound | VaultAccessFailed;

/**
 * Whether a folder or file named `name` is a dot entry (`.git`, `.obsidian`,
 * `.DS_Store`): kept by other apps and tools, not part of the vault's notes.
 */
export const isDotEntry = (name: string): boolean => name.startsWith(".");

/** Whether the file or folder at `path` is a dot entry or inside one, so it is left out of the vault. */
export const isInDotEntry = (path: NotePath): boolean => path.split("/").some(isDotEntry);

/**
 * A vault as an adapter (轉接器) offers it. `listTree` leaves out dot entries
 * and never walks into them, so a vault under git is not listed through
 * `.git`; it reports the rest as it is, in any order, and `visibleTree`
 * sorts it for the file tree. What is in one can still be read and written
 * by its path, as the tasks file is (`.kushi/tasks.json`).
 */
export interface Vault {
  /** The vault's folder name. */
  readonly name: string;
  /** Every folder and file in the vault, nested, dot entries and what is inside them left out. */
  readonly listTree: () => AsyncResult<readonly VaultEntry[], ListTreeError>;
  /** The text and version of the file at `path`. */
  readonly readNote: (path: NotePath) => AsyncResult<NoteFile, ReadNoteError>;
  /** The bytes of the file at `path` as they are, any kind of file (an image), never decoded. */
  readonly readBytes: (path: NotePath) => AsyncResult<Uint8Array<ArrayBuffer>, ReadBytesError>;
  /**
   * Replaces the text of the existing file at `path`, stored as UTF-8 (a
   * leading U+FEFF becomes a BOM), only if the file is still at `expected`,
   * the version Kushi last read or wrote. Gives the file's new version.
   */
  readonly writeNote: (
    path: NotePath,
    text: string,
    expected: FileVersion,
  ) => AsyncResult<WrittenVersion, WriteNoteError>;
  /**
   * Creates a file at `path` holding `text`, stored like `writeNote` does,
   * along with the folders above it that are missing. Never writes over
   * anything already there. Gives the new file's version. With
   * `conflictOf`, the note is a conflict copy (衝突副本) of the note there:
   * a vault that keeps an activity log says so; others need not.
   */
  readonly createNote: (
    path: NotePath,
    text: string,
    options?: CreateNoteOptions,
  ) => AsyncResult<WrittenVersion, CreateNoteError>;
  /**
   * Creates a file at `path` holding `bytes` as they are, any kind of file
   * (an image, a note imported), along with the folders above it that are
   * missing. Never writes over anything already there, and a file cut short
   * is never left at `path`. Gives the new file's version.
   */
  readonly createFile: (
    path: NotePath,
    bytes: Uint8Array<ArrayBuffer>,
  ) => AsyncResult<FileVersion, CreateFileError>;
  /** The version of the file at `path`, any kind of file, without reading its content. */
  readonly readVersion: (path: NotePath) => AsyncResult<FileVersion, ReadVersionError>;
  /**
   * Moves the file at `from` (any kind of file) to `to`, its bytes as they
   * are, along with the folders above `to` that are missing, only if it is
   * still at `expected`. Never writes over anything already at `to`. A move
   * changes no content, so on ChangedOutside the caller reads the version
   * again and moves with that.
   */
  readonly moveFile: (
    from: NotePath,
    to: NotePath,
    expected: FileVersion,
  ) => AsyncResult<void, MoveFileError>;
  /**
   * Creates a folder at `path`, empty, along with the folders above it that
   * are missing. Never stands in for anything already there, a folder
   * either. A folder move uses it so empty folders move too.
   */
  readonly createFolder: (path: NotePath) => AsyncResult<void, CreateFolderError>;
  /**
   * Removes the folder at `path` only if nothing is in it. The vault offers
   * no folder move (Chromium's `move()` moves files only, and a remote
   * drive may have no folders): a folder moves file by file, and the
   * folders left behind are removed with this, deepest first.
   */
  readonly removeEmptyFolder: (path: NotePath) => AsyncResult<void, RemoveEmptyFolderError>;
}
