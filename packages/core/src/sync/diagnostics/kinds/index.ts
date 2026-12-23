// Every kind of diagnostic event, by its `_tag`. To add one, write its fields
// in a file of its own beside this one, and list it here: the types, the
// recorder, the reading and the path tokens all follow from the fields.
import { appStarted } from "./app-started.ts";
import { clientRequest } from "./client-request.ts";
import { conflictCopyMade } from "./conflict-copy-made.ts";
import { connectionChanged } from "./connection-changed.ts";
import { entryDeleted } from "./entry-deleted.ts";
import { entryMoved } from "./entry-moved.ts";
import { filesImported } from "./files-imported.ts";
import { noteOpened } from "./note-opened.ts";
import { noteSaved } from "./note-saved.ts";
import { pendingSent } from "./pending-sent.ts";
import { problemMarker } from "./problem-marker.ts";
import { serverRequest } from "./server-request.ts";
import {
  folderLook,
  idleSyncs,
  sync,
  syncFile,
  syncResumed,
  syncStalled,
  syncStarted,
} from "./sync.ts";
import { uncaughtException } from "./uncaught-exception.ts";

export const KINDS = {
  ClientRequest: clientRequest,
  ProblemMarker: problemMarker,
  ServerRequest: serverRequest,
  SyncStarted: syncStarted,
  Sync: sync,
  IdleSyncs: idleSyncs,
  SyncStalled: syncStalled,
  SyncResumed: syncResumed,
  SyncFile: syncFile,
  FolderLook: folderLook,
  UncaughtException: uncaughtException,
  AppStarted: appStarted,
  NoteOpened: noteOpened,
  NoteSaved: noteSaved,
  ConflictCopyMade: conflictCopyMade,
  EntryMoved: entryMoved,
  EntryDeleted: entryDeleted,
  FilesImported: filesImported,
  ConnectionChanged: connectionChanged,
  PendingSent: pendingSent,
};
