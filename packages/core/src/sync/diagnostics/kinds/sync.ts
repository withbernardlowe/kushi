// The syncs of a folder that holds a vault: the app's Local Copy (本機副本)
// and `kushi sync`. What records them is ../../sync-log.ts.
import { field } from "../field.ts";

/**
 * How a sync goes about it: `full` lists both sides (完整同步); `files` sends
 * the files Kushi changed, and `received` takes in what the server pushed,
 * each a file at a time (單檔同步).
 */
export const SYNC_SCOPES = ["full", "files", "received"] as const;

/** What asked for a sync. One sync may answer several. */
export const SYNC_TRIGGERS = [
  /** The vault opened, or the CLI started. */
  "open",
  /** Kushi changed a file. */
  "save",
  /** The server pushed a change. */
  "push",
  /** A look at the folder now and then found a change made by another program. */
  "look",
  /** The person came back to Kushi. */
  "return",
  /** The device is online again. */
  "online",
  /** An earlier sync failed, or left files the server failed on. */
  "retry",
  /** The person asked for it. */
  "manual",
  /** A file or folder is renamed or moved, before and after which everything is synced. */
  "move",
  /** The server no longer knew where this device was in its changes. */
  "cursorExpired",
  /** Syncing could not be stopped (停止同步), and goes on. */
  "stopFailed",
] as const;

/** Why the single-file sync leaves a file to the full sync (`FullSyncReason`). */
export const NEEDS_FULL_SYNC_REASONS = [
  /** No sync of the folder has finished yet. */
  "neverSynced",
  /** The rules (`.kushi/ignore`) changed, or are not certain. */
  "rulesChanged",
  /** The rules exclude the file. */
  "excluded",
  /** A conflict copy is still to be sent. */
  "unsentConflictCopy",
  /** An earlier sync left the file as it was, or unsynced. */
  "leftBefore",
  /** The file is new, in a folder both sides did not hold after the last sync. */
  "newFolder",
  /** No file is there, and Kushi did not delete one: it moved, another program deleted it, or it is a folder. */
  "goneHere",
  /** A file gone from its path may be the new one at another, which keeps its history. */
  "moved",
  /** Another file has the same name but for case, where that does not tell them apart. */
  "caseClash",
  /** A folder was at the file's path. */
  "kindClash",
  /** The file is over its size limit. */
  "tooLarge",
  /** What version the server has is not known. */
  "unknownVersion",
  /** The server has another version, no file there, or one where it is new here: changed on both sides. */
  "changedThere",
  /** The server failed on the file, and may have taken it or not. */
  "serverFailed",
  // Only when receiving (`receiveChanges`):
  /** A change that is not of one file: a move, or a folder's. */
  "otherChange",
  /** This device sent a change of the file that the sync state does not hold. */
  "sentBefore",
  /** The folder no longer holds what both sides held: changed on both sides. */
  "changedHere",
  /** This device cannot hold a file by that name. */
  "cannotHold",
  /** When the version the server has was modified is not known. */
  "unknownTime",
] as const;

/** Why everything is synced rather than single files. */
export const FULL_SYNC_REASONS = [
  ...NEEDS_FULL_SYNC_REASONS,
  /** There were too many changes at once. */
  "manyChanges",
] as const;

/** What a sync does, one after another; gone back to, a step adds up. */
export const SYNC_STEPS = [
  /** Waiting for another sync, or a look at the folder, in this tab or another. */
  "lock",
  "readState",
  "listServer",
  "listFolder",
  "compare",
  /** Renames of files and folders, made on the other side. */
  "move",
  /** Sending, fetching and deleting files. */
  "transfer",
  /** Making and removing folders, for which both sides are listed again. */
  "folders",
  "reports",
  "saveState",
] as const;

/** What is done with one file. `leave`: it is left as it was, on both sides. */
export const FILE_ACTIONS = [
  "upload",
  "download",
  "deleteThere",
  "moveThere",
  "readHere",
  "writeHere",
  "deleteHere",
  "moveHere",
  "leave",
] as const;

/** Why a file is left as it was. */
export const LEFT_REASONS = [
  "cannotHold",
  "caseClash",
  "kindClash",
  "changedDuringSync",
  // Those of a file not synced (沒同步).
  "TooLarge",
  "ServerFailed",
  "ChangedElsewhere",
] as const;

const scope = field.oneOf(SYNC_SCOPES);
const triggers = field.someOf(SYNC_TRIGGERS);
const step = field.optional(field.oneOf(SYNC_STEPS));

/**
 * A sync under way, whose `Sync` comes when it ends: one without never did.
 * Told of a full sync once it finds something to do, and of any that takes
 * over a second, so that those without changes can be told as one.
 */
export const syncStarted = {
  /** None while it still waits for its turn: which it is, is known only then. */
  scope: field.optional(scope),
  triggers,
  /** How long before this it began, in milliseconds. */
  agoMs: field.number,
  fullSyncReason: field.optional(field.oneOf(FULL_SYNC_REASONS)),
};

/** A sync that ended, however it did. */
export const sync = {
  scope: field.optional(scope),
  triggers,
  /**
   * `needsFullSync`: single files were not certain to be right, and a full
   * sync follows. `dropped`: once its turn came there was nothing to sync any
   * more, syncing having stopped (停止同步); told only when its start was.
   */
  outcome: field.oneOf(["ok", "failed", "needsFullSync", "dropped", "crashed"]),
  /** What stopped it, and the HTTP status when the server failed. */
  error: field.optional(field.errorTag),
  status: field.optional(field.number),
  /** Of a full sync: why it was not of single files. Of single files: why a full one follows. */
  fullSyncReason: field.optional(field.oneOf(FULL_SYNC_REASONS)),
  /** The file that made it so. */
  path: field.optional(field.path),
  durationMs: field.number,
  steps: field.optional(field.steps(SYNC_STEPS)),
  /** How long of it nothing ran here: the computer slept, or the browser held the tab back. */
  pausedMs: field.optional(field.number),
  /** The files there are on either side; only a full sync knows. */
  files: field.optional(field.number),
  /** The files to go through: that differ, or, of single files, that it was asked for. */
  differing: field.number,
  /** Those of them gone through. */
  done: field.number,
  /** Files the server took, conflict copies too, and their bytes. */
  uploaded: field.number,
  uploadedBytes: field.number,
  /** Files the server gave, and their bytes. */
  downloaded: field.number,
  downloadedBytes: field.number,
  /** Files deleted, and files and folders moved, on either side. */
  deleted: field.number,
  moved: field.number,
  conflictCopies: field.number,
  /** Files left as they were: not synced (沒同步), and for any other reason. */
  unsynced: field.number,
  skipped: field.number,
  /** In the first listing of the folder: the files whose hash was known without reading them. */
  hashCacheHits: field.optional(field.number),
};

/** Syncs of one scope, one after another, that had nothing to do. */
export const idleSyncs = {
  scope,
  /** What asked for any of them. */
  triggers,
  times: field.number,
  longestMs: field.number,
  totalMs: field.number,
};

/** A sync in which nothing has got any further for half a minute, not counting sleep. */
export const syncStalled = {
  scope: field.optional(scope),
  step,
  waitedMs: field.number,
  differing: field.number,
  done: field.number,
};

/** A sync told of as stalled got further, or ended. */
export const syncResumed = {
  scope: field.optional(scope),
  step,
  waitedMs: field.number,
};

/** One file in a sync, told of only when something failed on it, or took very long. */
export const syncFile = {
  action: field.oneOf(FILE_ACTIONS),
  path: field.optional(field.path),
  /** Where it was to move to. */
  to: field.optional(field.path),
  durationMs: field.number,
  error: field.optional(field.errorTag),
  status: field.optional(field.number),
  /** Why it is left as it was; told when that is new. */
  reason: field.optional(field.oneOf(LEFT_REASONS)),
};

/** A look at the folder that found a change made by another program, or took over a second. */
export const folderLook = {
  trigger: field.oneOf(["look", "return"]),
  changed: field.boolean,
  durationMs: field.number,
};
