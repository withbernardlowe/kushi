// The sync protocol between Kushi (the app, the CLI) and a Kushi server
// (Kushi 伺服器): what one vault on the server offers, and the changes it
// reports. The in-memory server and the real Worker both implement
// `ServerVault`; `describeProtocolContract` holds them to the same rules.
import type { AsyncResult, Result } from "../lib/result/index.ts";
import { err, ok } from "../lib/result/index.ts";
import type { AlreadyExists, FileNotFound, FolderNotEmpty, NotePath } from "../core/vault/index.ts";
import type { Unsubscribe } from "./capabilities.ts";
import type { SearchHit } from "./search.ts";

/** The protocol version this code speaks. A server reports its own at `/.well-known`. */
export const API_VERSION = 1;

/**
 * Which version of a file the server holds. Opaque: the server makes it, and
 * a client only sends it back or compares it for equality.
 */
export type ServerVersion = string;

/** The SHA-256 of a file's bytes, 64 lowercase hex digits (see `sha256Hex`). */
export type ContentHash = string;

/**
 * Where in a vault's change log a client has got to. Opaque: the server
 * makes it, and a client only sends it back.
 */
export type Cursor = string;

/** A file in the vault's file list: a note or an attachment. */
export type ListedFile = {
  readonly kind: "file";
  readonly path: NotePath;
  readonly version: ServerVersion;
  readonly hash: ContentHash;
};

/** A folder in the vault's file list; empty folders are listed too. */
export type ListedFolder = {
  readonly kind: "folder";
  readonly path: NotePath;
};

/** An entry of the file list (清單項目). */
export type ListEntry = ListedFile | ListedFolder;

/** Why a file changed: written by a client, or rewritten by the server when a rename moved what it links to. */
export type ChangeReason = "edit" | "renameLinks";

/** A change in the vault's change log. */
export type ChangeEvent =
  /** An existing file got new content. */
  | {
      readonly type: "write";
      readonly path: NotePath;
      readonly version: ServerVersion;
      readonly hash: ContentHash;
      readonly reason: ChangeReason;
    }
  /** A file or folder appeared. A file's missing folders come first, each an event of its own. */
  | { readonly type: "create"; readonly entry: ListEntry }
  /** A file or an empty folder went away. */
  | { readonly type: "delete"; readonly path: NotePath }
  /** A file moved, its content and version unchanged. */
  | { readonly type: "moveFile"; readonly from: NotePath; readonly to: NotePath }
  /** A folder moved with everything inside it: one event for the whole prefix. */
  | { readonly type: "moveFolder"; readonly from: NotePath; readonly to: NotePath };

/** The whole file list, and the cursor to follow changes from. */
export type Listing = {
  readonly entries: readonly ListEntry[];
  readonly cursor: Cursor;
};

/** The changes after a cursor, oldest first, and the cursor after the last of them. */
export type Changes = {
  readonly changes: readonly ChangeEvent[];
  readonly cursor: Cursor;
};

/** What a subscription to a vault's changes calls. */
export type ChangeListener = {
  /** Each batch of changes as the server pushes it, oldest first, with the cursor after it. */
  readonly changes: (changes: Changes) => void;
  /**
   * The connection is gone, and no more changes come. Not called after the
   * subscription is stopped. Subscribing again from the last cursor catches up.
   */
  readonly lost: () => void;
};

/** A file as read: its bytes as they are, its version and hash. */
export type ReadFile = {
  readonly content: Uint8Array<ArrayBuffer>;
  readonly version: ServerVersion;
  readonly hash: ContentHash;
};

/** A note as a batch read gives it: its text, version and hash. */
export type ReadNote = {
  readonly path: NotePath;
  readonly text: string;
  readonly version: ServerVersion;
  readonly hash: ContentHash;
};

/** What a write or a create gives: the file's new version and hash. */
export type Written = {
  readonly version: ServerVersion;
  readonly hash: ContentHash;
};

/** The file is not the version a write or delete was based on. */
export class VersionConflict {
  readonly _tag = "VersionConflict";
  constructor(
    readonly path: NotePath,
    readonly current: ServerVersion,
  ) {}
}

/** The access the client was given does not cover this vault or this request. */
export class Forbidden {
  readonly _tag = "Forbidden";
}

/** The server speaks a protocol version this client does not. */
export class IncompatibleApiVersion {
  readonly _tag = "IncompatibleApiVersion";
  constructor(
    readonly server: number,
    readonly client: number,
  ) {}
}

/** The server could not be reached or gave something that is not the protocol. */
export class ServerUnreachable {
  readonly _tag = "ServerUnreachable";
  constructor(readonly cause: unknown) {}
}

/** What any request can fail with, besides what is particular to it. */
export type RequestError = Forbidden | IncompatibleApiVersion | ServerUnreachable;

/** How a move treats the links to what it moves. */
export type MoveOptions = {
  /**
   * `rewrite`: every note whose links the move changes is rewritten, in the
   * same step, to point where it pointed (ADR 0009), each logged with the
   * reason `renameLinks`. `keep`: no note is touched, for a client that has
   * rewritten them itself (Obsidian, through the CLI).
   */
  readonly links: "rewrite" | "keep";
  /** Moves the file at `from` only if it is still this version; with it, a folder there is FileNotFound. */
  readonly expected?: ServerVersion;
};

/** A note a move rewrote: its path after the move, its new version and hash. */
export type RewrittenNote = {
  readonly path: NotePath;
  readonly version: ServerVersion;
  readonly hash: ContentHash;
};

/** What a move gives: the notes whose links it rewrote. */
export type Moved = { readonly rewritten: readonly RewrittenNote[] };

/** The error codes as they travel over the wire. */
export type ErrorCode =
  | "version_conflict"
  | "already_exists"
  | "not_found"
  | "folder_not_empty"
  | "forbidden"
  | "incompatible_api_version";

/**
 * One vault on a Kushi server, as the sync protocol offers it. Paths are
 * listed as they are, dot entries too: what a client leaves out is up to
 * the client.
 */
export interface ServerVault {
  /** The protocol version the server speaks. */
  readonly apiVersion: () => AsyncResult<number, RequestError>;
  /** Every file and folder, and the cursor to follow changes from. */
  readonly list: () => AsyncResult<Listing, RequestError>;
  /** The changes made after `cursor`, which `list` or an earlier call gave. */
  readonly changesSince: (cursor: Cursor) => AsyncResult<Changes, RequestError>;
  /**
   * Has the server push the vault's changes as they are made (即時推送):
   * first those after `cursor`, if any, then each new one. Ok once the
   * subscription is in place, with a function that stops it.
   */
  readonly subscribe: (
    cursor: Cursor,
    listener: ChangeListener,
  ) => AsyncResult<Unsubscribe, RequestError>;
  /** The bytes, version and hash of the file at `path`. FileNotFound: no file is there. */
  readonly read: (path: NotePath) => AsyncResult<ReadFile, FileNotFound | RequestError>;
  /**
   * The text of each note at `paths` (批次讀取), in any order. What is not a
   * note there (nothing, a folder, an attachment, a note that is not UTF-8)
   * is left out: read it with `read`.
   */
  readonly readMany: (paths: readonly NotePath[]) => AsyncResult<readonly ReadNote[], RequestError>;
  /**
   * Replaces the content of the existing file at `path`, only if it is
   * still at `expected`. FileNotFound: no file is there.
   */
  readonly write: (
    path: NotePath,
    content: Uint8Array<ArrayBuffer>,
    expected: ServerVersion,
  ) => AsyncResult<Written, VersionConflict | FileNotFound | RequestError>;
  /**
   * Creates a file at `path`, with the folders above it that are missing,
   * only if nothing is there yet. FileNotFound: a file stands where one of
   * the folders above should be.
   */
  readonly create: (
    path: NotePath,
    content: Uint8Array<ArrayBuffer>,
  ) => AsyncResult<Written, AlreadyExists | FileNotFound | RequestError>;
  /** Creates an empty folder at `path`, with the folders above it, as `create` does a file. */
  readonly createFolder: (
    path: NotePath,
  ) => AsyncResult<void, AlreadyExists | FileNotFound | RequestError>;
  /** Deletes the file at `path`, only if it is still at `expected`. FileNotFound: no file is there. */
  readonly deleteFile: (
    path: NotePath,
    expected: ServerVersion,
  ) => AsyncResult<void, VersionConflict | FileNotFound | RequestError>;
  /**
   * Moves the file or folder at `from`, with everything inside it, to `to`,
   * creating the folders above `to` that are missing, in one step: the log
   * has one `moveFile` or `moveFolder` (after those folders' `create`),
   * then a `write` for each note whose links were rewritten. A file keeps
   * its version. FileNotFound: nothing is at `from`, or a file stands where
   * a folder above `to` should be; AlreadyExists: something is at `to`.
   * Moving a folder inside itself is a defect of the client.
   */
  readonly move: (
    from: NotePath,
    to: NotePath,
    options: MoveOptions,
  ) => AsyncResult<Moved, VersionConflict | AlreadyExists | FileNotFound | RequestError>;
  /** Deletes the folder at `path`, only if nothing is in it. FileNotFound: no folder is there. */
  readonly deleteFolder: (
    path: NotePath,
  ) => AsyncResult<void, FolderNotEmpty | FileNotFound | RequestError>;
  /**
   * The notes whose current text holds `query`, ignoring case: attachments
   * are not searched. The most hits first; see `searchNotes`.
   */
  readonly search: (query: string) => AsyncResult<readonly SearchHit[], RequestError>;
}

/** The oldest server version this client still speaks: the one before the current. */
const OLDEST_API_VERSION = Math.max(1, API_VERSION - 1);

/**
 * Whether this client can talk to a server speaking `server`: the current
 * version or the one before it.
 */
export const checkApiVersion = (server: number): Result<void, IncompatibleApiVersion> =>
  server >= OLDEST_API_VERSION && server <= API_VERSION
    ? ok(undefined)
    : err(new IncompatibleApiVersion(server, API_VERSION));
