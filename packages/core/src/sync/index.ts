// The sync layer: the protocol between Kushi and a Kushi server, the
// adapters' capabilities, the full mirror, and in-memory sides for tests. The contract
// (`protocol-contract.ts`) is imported from its own module, as it needs Vitest.
export type {
  BatchNote,
  Capabilities,
  ExtendedCapabilities,
  HistoryEntry,
  Relinked,
  SearchHit,
  ServerMoveError,
  Unsubscribe,
  VaultAdapter,
} from "./capabilities.ts";
export { filesBehind } from "./already-synced.ts";
export { applyChanges } from "./file-list.ts";
export { HISTORY_STEP_MS, KEPT_MS, keptSince, startsNewVersion } from "./history.ts";
export { type FollowOptions, followChanges } from "./follow-changes.ts";
export {
  createRelinkLog,
  type Relink,
  type RelinkLog,
  redoRelinks,
  writeRedoingRelinks,
} from "./relinks.ts";
export { namesAMoveChanges, notesMovedBy, planServerMove } from "./server-move.ts";
export {
  DEFAULT_IGNORE_TEXT,
  type EntryKind,
  type ExcludedPaths,
  excludedPathsIn,
  IGNORE_FILE_PATH,
  LOCAL_STATE_FOLDER,
  parseExcludedPaths,
} from "./excluded-paths.ts";
export {
  CannotHoldName,
  type LocalEntry,
  type LocalFolder,
  LocalChanged,
  LocalFolderFailed,
  type FolderListing,
} from "./local-folder.ts";
export { createMemoryLocalFolder, type MemoryLocalFolder } from "./memory-local-folder.ts";
export {
  createMemoryServerVault,
  type MemoryServerSeed,
  type MemoryServerVault,
} from "./memory-server.ts";
export { MAX_MATCHES_PER_NOTE, MAX_SEARCH_HITS, type SearchMatch, searchNotes } from "./search.ts";
export { serverCapabilities } from "./server-capabilities.ts";
export {
  conflictCopyPath,
  EMPTY_MIRROR_BASE,
  excludedOnServer,
  type KnownFiles,
  type MirrorBase,
  type MirrorError,
  type MirrorOptions,
  type MirrorReport,
  pruneExcludedOnServer,
  settleSent,
  type ServerFile,
  type SkippedPath,
  type SkipReason,
  syncMirror,
  type UnsyncedFile,
  type UnsyncedReason,
} from "./mirror.ts";
export { type ChangesReceived, receiveChanges, type ReceiveOptions } from "./receive-changes.ts";
export { forgetSent, noSentChanges, type SentChanges } from "./sent-changes.ts";
export {
  createSyncLog,
  type LoggedFullSyncReason,
  noSyncLog,
  noSyncRun,
  SLOW_FILE_MS,
  type SyncLog,
  type SyncLogOptions,
  type SyncRun,
  type SyncScope,
  type SyncTrigger,
} from "./sync-log.ts";
export { nextRetryDelay } from "./retry-delay.ts";
export {
  type FilesSynced,
  type FullSyncReason,
  NeedsFullSync,
  syncFiles,
  type SyncFilesOptions,
} from "./sync-files.ts";
export {
  NO_REPORT_STATE,
  parseReportState,
  type ReportedUnsynced,
  reportOf,
  type ReportState,
  sendReports,
  UNSENT_REPORTS_MAX,
} from "./reports.ts";
export {
  API_VERSION,
  type ChangeEvent,
  type ChangeListener,
  type ChangeReason,
  type Changes,
  checkApiVersion,
  type ContentHash,
  type Cursor,
  CursorExpired,
  type ErrorCode,
  Forbidden,
  IncompatibleApiVersion,
  type ListedFile,
  modifiedAtAfter,
  withModifiedAt,
  type WithModifiedAt,
  type ListedFolder,
  type ListEntry,
  type Listing,
  type HistoryVersion,
  type Moved,
  type MoveOptions,
  NoThumbnail,
  NotInTrash,
  type ReadFile,
  type ReadNote,
  type RequestError,
  type RewrittenNote,
  ServerFailed,
  ServerUnreachable,
  type ServerVault,
  type ServerVersion,
  type Thumbnail,
  TooLarge,
  type TrashedFile,
  Unauthenticated,
  type Untrashed,
  VersionConflict,
  type VersionContent,
  type Written,
} from "./protocol.ts";
export { THUMBNAIL_SIZE } from "./thumbnails.ts";
export {
  exceededLimit,
  MAX_ATTACHMENT_BYTES,
  MAX_NOTE_BYTES,
  MAX_UNHASHED_UPLOAD_BYTES,
  SIZE_LIMITS,
  type SizeLimits,
  sizeLabel,
  tooLargeLabel,
} from "./limits.ts";
