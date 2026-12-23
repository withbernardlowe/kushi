// The sync protocol between the Kushi app and a Kushi server
// (Kushi 伺服器): what one vault on the server offers, and the changes it
// reports. The in-memory server and the real Worker both implement
// `ServerVault`; `describeProtocolContract` holds them to the same rules.
import type { AsyncResult, Result } from "../lib/result/index.ts";
import { err, ok, unreachable } from "../lib/result/index.ts";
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

/**
 * When a file was last modified (修改時間), in milliseconds since the epoch:
 * when the server took the last write a client made to it. A move keeps it,
 * and so does the server rewriting the file's links for one (`renameLinks`).
 * Not for telling versions apart, which `ServerVersion` does. Absent from a
 * server that does not keep it, and from a change logged before it did.
 */
export type WithModifiedAt = { readonly modifiedAt?: number };

/** A file in the vault's file list: a note or an attachment. */
export type ListedFile = WithModifiedAt & {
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

/** `modifiedAt` as the field that holds it, left out when not known. */
export const withModifiedAt = (modifiedAt: number | undefined): WithModifiedAt =>
  modifiedAt === undefined ? {} : { modifiedAt };

/**
 * The modification time of a file after `change`: the one the change gives,
 * or, when it gives none, the last one known, that of `before`, the entry
 * at the file's path until then.
 */
export const modifiedAtAfter = (
  change: WithModifiedAt,
  before: ListEntry | undefined,
): WithModifiedAt =>
  withModifiedAt(change.modifiedAt ?? (before?.kind === "file" ? before.modifiedAt : undefined));

/** Why a file changed: written by a client, or rewritten by the server when a rename moved what it links to. */
export type ChangeReason = "edit" | "renameLinks";

/** A change in the vault's change log. */
export type ChangeEvent =
  /** An existing file got new content. For `renameLinks`, `modifiedAt` is the time it keeps. */
  | (WithModifiedAt & {
      readonly type: "write";
      readonly path: NotePath;
      readonly version: ServerVersion;
      readonly hash: ContentHash;
      readonly reason: ChangeReason;
    })
  /**
   * A file or folder appeared. A file's missing folders come first, each an
   * event of its own. `conflictOf`: the file is a conflict copy (衝突副本)
   * of the file there, made by the client that created it. A client that
   * does not know the field ignores it.
   */
  | { readonly type: "create"; readonly entry: ListEntry; readonly conflictOf?: NotePath }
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

/** What a write or a create gives: the file's new version, hash and modification time. */
export type Written = WithModifiedAt & {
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

/**
 * The file is larger than the server takes (413 `too_large`): `limit` is the
 * most it takes, in bytes (see `SIZE_LIMITS`). Only this file is refused.
 */
export class TooLarge {
  readonly _tag = "TooLarge";
  constructor(
    readonly path: NotePath,
    readonly limit: number,
  ) {}
}

/**
 * An image's thumbnail (縮圖): a WebP of `THUMBNAIL_SIZE` pixels square, the
 * image cropped to fill it, an animation's first frame.
 */
export type Thumbnail = {
  readonly content: Uint8Array<ArrayBuffer>;
  /** The hash of the image it was made from, not of the thumbnail. */
  readonly hash: ContentHash;
};

/**
 * The file at `path` has no thumbnail. `hash` is that of its content, which
 * never will have one: too large, an SVG, an AVIF, a broken image, or no
 * image. Absent when the server is from before thumbnails: it makes none for
 * any file until it is upgraded, so it says nothing about this content.
 */
export class NoThumbnail {
  readonly _tag = "NoThumbnail";
  constructor(
    readonly path: NotePath,
    readonly hash?: ContentHash,
  ) {}
}

/** Nothing in the trash has this ID: never there, put back, or kept past 30 days. */
export class NotInTrash {
  readonly _tag = "NotInTrash";
  constructor(readonly id: string) {}
}

/**
 * The server does not know this cursor (it never gave it, or the vault was
 * made anew): the client lists the vault from scratch and follows from there.
 */
export class CursorExpired {
  readonly _tag = "CursorExpired";
  constructor(readonly cursor: Cursor) {}
}

/**
 * The server does not accept the sign-in: the token is missing, expired or
 * revoked (401). Signing in again fixes it.
 */
export class Unauthenticated {
  readonly _tag = "Unauthenticated";
}

/**
 * The sign-in is accepted, but the access it was given does not cover this
 * vault or this request (403 `forbidden`): the vault was not granted, or the
 * scope is too narrow.
 */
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

/**
 * The server answered, but failed on the request (a 5xx answer, `status`):
 * it can be reached, and another request, or the same one later, may work.
 */
export class ServerFailed {
  readonly _tag = "ServerFailed";
  constructor(readonly status: number) {}
}

/** What any request can fail with, besides what is particular to it. */
export type RequestError =
  | Unauthenticated
  | Forbidden
  | IncompatibleApiVersion
  | ServerUnreachable
  | ServerFailed;

/** How a file is created. */
export type CreateOptions = {
  /** The file is a conflict copy (衝突副本) of the file at this path. */
  readonly conflictOf?: NotePath;
};

/** How a move treats the links to what it moves. */
export type MoveOptions = {
  /**
   * `rewrite`: every note whose links the move changes is rewritten, in the
   * same step, to point where it pointed (ADR 0009), each logged with the
   * reason `renameLinks`. `keep`: no note is touched, for a client that has
   * rewritten them itself (Obsidian, through a Local Copy).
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

/**
 * A version of a file the server keeps in its history (歷史版本). Writes from
 * one device within ten minutes share a version, and all writes to the task
 * store within a day do (see `startsNewVersion`), so the newest one holds the
 * file's current content.
 */
export type HistoryVersion = {
  /** Opaque: the server makes it, and a client only sends it back. */
  readonly id: string;
  /** When the version was last saved, in milliseconds since the epoch. */
  readonly savedAt: number;
  readonly hash: ContentHash;
};

/** A past version's bytes. */
export type VersionContent = {
  readonly content: Uint8Array<ArrayBuffer>;
  readonly hash: ContentHash;
};

/** A deleted file, kept in the trash (垃圾桶) for 30 days. */
export type TrashedFile = {
  /** Opaque: the server makes it, and a client only sends it back. */
  readonly id: string;
  /** Where the file was. */
  readonly path: NotePath;
  /** When it was deleted, in milliseconds since the epoch. */
  readonly deletedAt: number;
  readonly hash: ContentHash;
};

/** What putting a file back from the trash gives: where it is, its new version, hash and modification time. */
export type Untrashed = Written & { readonly path: NotePath };

/**
 * Who made a change in the activity log (活動紀錄): a device (裝置, one
 * sign-in) or an integration key (整合金鑰), by the name the server shows
 * for it now. `name` is absent when the grant or key is gone.
 */
export type ActivityActor = {
  readonly kind: "device" | "integrationKey";
  readonly name?: string;
};

/**
 * Why a file did not sync (沒同步的檔案). It stays as it is on both sides,
 * and the next sync tries it again.
 */
export type UnsyncedReason =
  /**
   * Larger than the server takes: `size` bytes, over `limit` (see
   * `SIZE_LIMITS`). It is not sent until it shrinks, goes, or is excluded.
   */
  | { readonly _tag: "TooLarge"; readonly size: number; readonly limit: number }
  /** The server failed on this file (a 5xx answer, `status`); tried again later. */
  | { readonly _tag: "ServerFailed"; readonly status: number }
  /**
   * Deleted on this device while the server could not be reached, but changed
   * by another meanwhile: the deletion is dropped and the server's file stays.
   */
  | { readonly _tag: "ChangedElsewhere" };

/**
 * How a file reported as not synced stopped being so: it synced, the rules
 * exclude it now, it was deleted, or it is still not synced but for another
 * reason, which a report of its own tells.
 */
export type ResolvedHow = "synced" | "excluded" | "deleted" | "reasonChanged";

/**
 * What a client reports (回報) to the activity log: what only it knows,
 * which no change on the server tells.
 */
export type ReportEvent =
  /**
   * The file at `path` did not sync, for `reason`: a problem. `keptIn`: the
   * name of the folder it stays in, on the device that reported it.
   */
  | {
      readonly type: "unsynced";
      readonly path: NotePath;
      readonly reason: UnsyncedReason;
      readonly keptIn?: string;
    }
  /**
   * The file at `path`, reported as not synced, no longer is for the
   * reason reported: see `ResolvedHow`.
   */
  | {
      readonly type: "resolved";
      readonly path: NotePath;
      readonly how: ResolvedHow;
    }
  /**
   * An import (匯入) into `folder` (absent: the vault's root) is done:
   * `imported` files came in and `notImported` did not, the first
   * `IMPORT_FAILED_LISTED` of them in `failed`, each with why. A problem
   * when any did not come in.
   */
  | {
      readonly type: "imported";
      readonly folder?: NotePath;
      readonly imported: number;
      readonly notImported: number;
      readonly failed: readonly ImportFailure[];
    };

/**
 * Why a file of an import did not come in: larger than the server takes
 * (`size` bytes, over `limit`); the dropped file could not be read; a file
 * was already at its path; or the vault would not take it.
 */
export type ImportFailedReason =
  | { readonly _tag: "TooLarge"; readonly size: number; readonly limit: number }
  | { readonly _tag: "Unreadable" }
  | { readonly _tag: "Exists" }
  | { readonly _tag: "WriteFailed" };

/** A file of an import that did not come in: where it would have been, and why. */
export type ImportFailure = { readonly path: NotePath; readonly reason: ImportFailedReason };

/** The most files an import's report names among those that did not come in; the rest are counted. */
export const IMPORT_FAILED_LISTED = 100;

/** The paths a report is about, which a credential must reach to send it. */
export const reportedPaths = (event: ReportEvent): readonly NotePath[] => {
  switch (event.type) {
    case "unsynced":
    case "resolved":
      return [event.path];
    case "imported":
      return [
        ...(event.folder === undefined ? [] : [event.folder]),
        ...event.failed.map((each) => each.path),
      ];
    default:
      return unreachable(event);
  }
};

/**
 * A report as a client sends it: `id`, which the client makes, unique, so
 * sending it again logs it once; `at`, when it happened, in milliseconds
 * since the epoch.
 */
export type Report = {
  readonly id: string;
  readonly at: number;
  readonly event: ReportEvent;
};

/** The most reports one `report` call sends. */
export const REPORTS_MAX = 100;

/** What happened to the vault's files, in one entry of the activity log. */
export type ActivityEvent =
  /** What a client reported (`ServerVault.report`). */
  | ReportEvent
  /** A file or folder appeared: created, or put back from the trash. */
  | { readonly type: "create"; readonly kind: "file" | "folder"; readonly path: NotePath }
  /**
   * A client kept its version of the file at `from`, which both sides had
   * changed, in a new file at `path`: a conflict copy (衝突副本). A problem.
   */
  | { readonly type: "conflictCopy"; readonly path: NotePath; readonly from: NotePath }
  /** A file got new content, written by a client or rewritten for a rename (`reason`). */
  | { readonly type: "write"; readonly path: NotePath; readonly reason: ChangeReason }
  /** A file went to the trash, or an empty folder went away. */
  | { readonly type: "delete"; readonly kind: "file" | "folder"; readonly path: NotePath }
  /** A file moved; `rewritten`, when the move changed links, the notes whose links it rewrote. */
  | {
      readonly type: "moveFile";
      readonly from: NotePath;
      readonly to: NotePath;
      readonly rewritten?: readonly NotePath[];
    }
  /** A folder moved with everything in it; `rewritten` as for a file. */
  | {
      readonly type: "moveFolder";
      readonly from: NotePath;
      readonly to: NotePath;
      readonly rewritten?: readonly NotePath[];
    };

/**
 * One entry of the activity log: what happened, when, and who did it. A
 * run of saves to a file is one entry (see `mergedActivity`), and so is a
 * rename with the links it rewrote and the folders it made.
 */
export type ActivityEntry = {
  /** Opaque: the server makes it, and a client only sends it back (`ActivityQuery.before`). */
  readonly id: string;
  /** When it happened, in milliseconds since the epoch: the last of the saves it merges. */
  readonly at: number;
  /** When the first of the saves it merges happened; absent when it is one change. */
  readonly since?: number;
  readonly actor: ActivityActor;
  readonly event: ActivityEvent;
};

/** Which page of the activity log to read. */
export type ActivityQuery = {
  /** Only entries older than the entry with this ID: a page's `next`. From the newest when absent. */
  readonly before?: string;
  /** At most this many entries (`ACTIVITY_PAGE` when absent, never more than `ACTIVITY_PAGE_MAX`). */
  readonly limit?: number;
  /** Only the problems (問題, see `isProblem`). */
  readonly problems?: boolean;
};

/** Reads a page of a vault's activity log, as `ServerVault.activity` does. */
export type ReadActivity = (query?: ActivityQuery) => AsyncResult<ActivityPage, RequestError>;

/**
 * A page of the activity log, newest first; `next` reads the page after it,
 * absent on the last. `problems`: how many problems the whole log holds,
 * whichever page this is.
 */
export type ActivityPage = {
  readonly entries: readonly ActivityEntry[];
  readonly next?: string;
  readonly problems: number;
};

/** How many entries a page of the activity log holds when the query does not say. */
export const ACTIVITY_PAGE = 50;
/** The most entries a page of the activity log holds. */
export const ACTIVITY_PAGE_MAX = 200;

/** The page size a query asks for, within 1 and `ACTIVITY_PAGE_MAX`. */
export const activityLimit = (query: ActivityQuery): number =>
  Math.min(Math.max(Math.floor(query.limit ?? ACTIVITY_PAGE), 1), ACTIVITY_PAGE_MAX);

/** The error codes as they travel over the wire. */
export type ErrorCode =
  | "version_conflict"
  | "already_exists"
  | "not_found"
  | "not_in_trash"
  /** The server is from before this request was in the protocol. */
  | "no_such_route"
  | "no_thumbnail"
  | "folder_not_empty"
  | "forbidden"
  | "incompatible_api_version"
  | "cursor_expired"
  | "too_large"
  | "hash_mismatch";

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
  readonly changesSince: (cursor: Cursor) => AsyncResult<Changes, CursorExpired | RequestError>;
  /**
   * Has the server push the vault's changes as they are made (即時推送):
   * first those after `cursor`, if any, then each new one. Ok once the
   * subscription is in place, with a function that stops it.
   */
  readonly subscribe: (
    cursor: Cursor,
    listener: ChangeListener,
  ) => AsyncResult<Unsubscribe, CursorExpired | RequestError>;
  /** The bytes, version and hash of the file at `path`. FileNotFound: no file is there. */
  readonly read: (path: NotePath) => AsyncResult<ReadFile, FileNotFound | RequestError>;
  /**
   * The thumbnail (縮圖) of the image at `path`, made the first time any
   * device asks for that content. NoThumbnail: that file has none;
   * FileNotFound: no file is there. A server that cannot make it now (its
   * quota is used up, or Cloudflare Images fails) is ServerFailed (503): the
   * same request later may work. An integration key is Forbidden.
   */
  readonly thumbnail: (
    path: NotePath,
  ) => AsyncResult<Thumbnail, NoThumbnail | FileNotFound | RequestError>;
  /**
   * The text of each note at `paths` (批次讀取), in any order. What is not a
   * note there (nothing, a folder, an attachment, a note that is not UTF-8)
   * is left out: read it with `read`.
   */
  readonly readMany: (paths: readonly NotePath[]) => AsyncResult<readonly ReadNote[], RequestError>;
  /**
   * Replaces the content of the existing file at `path`, only if it is
   * still at `expected`. FileNotFound: no file is there; TooLarge: the
   * content is over its limit (see `SIZE_LIMITS`).
   */
  readonly write: (
    path: NotePath,
    content: Uint8Array<ArrayBuffer>,
    expected: ServerVersion,
  ) => AsyncResult<Written, VersionConflict | FileNotFound | TooLarge | RequestError>;
  /**
   * Creates a file at `path`, with the folders above it that are missing,
   * only if nothing is there yet. FileNotFound: a file stands where one of
   * the folders above should be; TooLarge: as `write`. With `conflictOf`,
   * the change log and the activity log tell it is a conflict copy of that file.
   */
  readonly create: (
    path: NotePath,
    content: Uint8Array<ArrayBuffer>,
    options?: CreateOptions,
  ) => AsyncResult<Written, AlreadyExists | FileNotFound | TooLarge | RequestError>;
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
  /**
   * The history of the file at `path`, newest first: the newest holds its
   * current content. A note's versions are kept for good, an attachment's
   * older ones for 30 days. A file keeps its history when it moves.
   * FileNotFound: no file is there.
   */
  readonly history: (
    path: NotePath,
  ) => AsyncResult<readonly HistoryVersion[], FileNotFound | RequestError>;
  /** The bytes of the version `id` of the file at `path`. FileNotFound: no such file or version. */
  readonly readVersion: (
    path: NotePath,
    id: string,
  ) => AsyncResult<VersionContent, FileNotFound | RequestError>;
  /**
   * Puts the content of the version `id` back as the file's current content,
   * only if the file is still at `expected`: a write, logged as an edit,
   * that always starts a new history version, so the restore can be undone.
   * FileNotFound: no such file or version.
   */
  readonly restoreVersion: (
    path: NotePath,
    id: string,
    expected: ServerVersion,
  ) => AsyncResult<Written, VersionConflict | FileNotFound | RequestError>;
  /** The deleted files still in the trash, the most recently deleted first. */
  readonly trash: () => AsyncResult<readonly TrashedFile[], RequestError>;
  /**
   * Puts the file `id` back from the trash where it was, with the folders
   * above it that are missing, logged as created. NotInTrash: no such file
   * in the trash; AlreadyExists: something is at its path now; FileNotFound:
   * a file stands where a folder above it should be.
   */
  readonly restoreTrashed: (
    id: string,
  ) => AsyncResult<Untrashed, NotInTrash | AlreadyExists | FileNotFound | RequestError>;
  /**
   * The activity log (活動紀錄), newest first, a page at a time: each change
   * to a file or folder, when and by whom, and the reports clients sent,
   * merged by time; the same for every device. With `problems`, only the
   * problems. What was logged before the server kept who and when is left out.
   */
  readonly activity: ReadActivity;
  /**
   * Logs `reports` (回報) in the activity log, by the device sending them:
   * at most `REPORTS_MAX`, more is a defect of the client. A report whose ID
   * was logged before is not logged again, so a client sends again what it
   * is not sure got there. A report is logged at its `at`, or now when that
   * is later; one older than the activity log keeps is not logged. Only a
   * device reports: an integration key is Forbidden. A report of a kind the
   * server does not know is left out.
   */
  readonly report: (reports: readonly Report[]) => AsyncResult<void, RequestError>;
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
