// The local side of a full mirror (鏡像): a folder on this device that holds
// every file of a vault. The app implements it over File System Access; tests
// use the in-memory one. Another program (Obsidian, Kushi in local mode) may
// write to the folder at any moment, so every change the mirror makes is
// conditional on the file still being what the mirror last saw.
import type { AsyncResult } from "../lib/result/index.ts";
import type { FileNotFound, FolderNotEmpty, NotePath } from "../core/vault/index.ts";
import type { ContentHash } from "./protocol.ts";

/** A file or folder in the local folder. Paths are in Unicode NFC. */
export type LocalEntry =
  | { readonly kind: "file"; readonly path: NotePath; readonly hash: ContentHash }
  | { readonly kind: "folder"; readonly path: NotePath };

/** The file is no longer what the mirror expected: another program changed it. */
export class LocalChanged {
  readonly _tag = "LocalChanged";
  constructor(readonly path: NotePath) {}
}

/** This device cannot hold a file or folder by that name (a name Windows refuses, say). */
export class CannotHoldName {
  readonly _tag = "CannotHoldName";
  constructor(
    readonly path: NotePath,
    readonly reason: string,
  ) {}
}

/** Reading or writing the local folder failed (a full disk, no permission). */
export class LocalFolderFailed {
  readonly _tag = "LocalFolderFailed";
  constructor(
    readonly path: string,
    readonly cause: unknown,
  ) {}
}

/** What listing a folder took: how many files it has, and how many had to be read to hash them. */
export type FolderListing = { readonly files: number; readonly hashed: number };

export interface LocalFolder {
  /** Whether two names differing only in case are two files here. */
  readonly caseSensitive: boolean;
  /** Every file, with its content hash, and every folder; excluded paths too. */
  readonly list: () => AsyncResult<readonly LocalEntry[], LocalFolderFailed>;
  /** What the last listing that went through took, for the Diagnostic Log; a folder need not tell. */
  readonly lastListing?: () => FolderListing | undefined;
  /**
   * A count that goes up as a listing gets on, over all listings, for the
   * Diagnostic Log to tell a long one from a stuck one; a folder need not tell.
   */
  readonly listingProgress?: () => number;
  readonly read: (
    path: NotePath,
  ) => AsyncResult<Uint8Array<ArrayBuffer>, FileNotFound | LocalFolderFailed>;
  /**
   * Puts `content` at `path` in one step, so no program reads half a file,
   * with the folders above it. Only if the file there still has the hash
   * `expected`, or, when `expected` is undefined, if no file is there.
   */
  readonly write: (
    path: NotePath,
    content: Uint8Array<ArrayBuffer>,
    expected: ContentHash | undefined,
  ) => AsyncResult<void, LocalChanged | CannotHoldName | LocalFolderFailed>;
  /** Deletes the file at `path` if it still has the hash `expected`; already gone is fine. */
  readonly deleteFile: (
    path: NotePath,
    expected: ContentHash,
  ) => AsyncResult<void, LocalChanged | LocalFolderFailed>;
  /**
   * Moves the file or folder at `from`, with everything inside it, to `to`
   * in one step, making the folders above `to`. Only if nothing is at `to`,
   * and, for a file (`expected` given), if it still has the hash `expected`.
   * LocalChanged: `from` is gone or changed, or something is at `to`.
   */
  readonly rename: (
    from: NotePath,
    to: NotePath,
    expected: ContentHash | undefined,
  ) => AsyncResult<void, LocalChanged | CannotHoldName | LocalFolderFailed>;
  /** Creates the folder at `path` with the folders above it; already there is fine. */
  readonly createFolder: (path: NotePath) => AsyncResult<void, CannotHoldName | LocalFolderFailed>;
  /** Deletes the folder at `path` if it is empty; already gone is fine. */
  readonly deleteFolder: (path: NotePath) => AsyncResult<void, FolderNotEmpty | LocalFolderFailed>;
}
