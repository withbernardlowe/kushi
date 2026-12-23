// The Diagnostic Log (診斷紀錄, ADR 0019): what an event is, how one is
// recorded, and how it may leave the device.
export { createDiagnosticsClient, type DiagnosticsClient } from "./client.ts";
export {
  type About,
  type DiagnosticEvent,
  type Envelope,
  ENVIRONMENTS,
  type EventOrigin,
  type EventTag,
  hasPaths,
  type NewEvent,
  parseDiagnosticEvent,
  parseSentEvent,
  parseSentEvents,
  type SentEvent,
  sentEvent,
} from "./event.ts";
export {
  createMemoryEventBuffer,
  type EventBuffer,
  type KeptEvent,
  type VaultPlace,
} from "./event-buffer.ts";
export {
  createExceptionLog,
  exceptionNameOf,
  type ExceptionLog,
  type ExceptionName,
  type ExceptionSource,
  framesOf,
} from "./exceptions.ts";
export { type Failure, failureOf } from "./failure.ts";
export {
  type DiagnosticId,
  diagnosticId,
  type ErrorTag,
  errorTagOf,
  fileAt,
  folderAt,
  MARKER_WORDS_MOST,
  type PersonsWords,
  personsWords,
  type RecordedPath,
  type SentPath,
  type SourceFile,
  STACK_FRAMES,
  type StackFrame,
  stackFrame,
} from "./field.ts";
export {
  type DiagnosticsBody,
  diagnosticsPaths,
  OPERATION_HEADER,
  parsePathKeyBody,
  type PathKeyBody,
  REQUEST_HEADER,
} from "./http.ts";
export { NOTE_SOURCES } from "./kinds/note-opened.ts";
export {
  API_ROUTES,
  MCP_TOOLS,
  SERVER_METHODS,
  SERVER_ROUTES,
  type ServerRoute,
} from "./kinds/server-request.ts";
export {
  BATCH_BYTES,
  BATCH_EVENTS,
  BATCH_MAX_BYTES,
  BUFFER_BYTES,
  bytesOf,
  EVENT_AGE_MS,
  isMarker,
  overCapacity,
} from "./limits.ts";
export {
  MARKER_CODE_BYTES,
  type MarkerCode,
  markerCodeOf,
  parseMarkerCode,
} from "./marker-code.ts";
export { createMemoryRecorder, type MemoryRecorder } from "./memory-recorder.ts";
export {
  createOutbox,
  type Outbox,
  type OutboxOptions,
  type PostOutcome,
  type SendOutcome,
} from "./outbox.ts";
export { keptPathKey, type PathKeyStore } from "./path-keys.ts";
export {
  type EntryKind,
  extensionOf,
  parsePathKey,
  parsePathToken,
  PATH_KEY_BYTES,
  type PathKey,
  type PathToken,
  pathToken,
} from "./path-token.ts";
export {
  createRecorder,
  type DiagnosticClock,
  noRecorder,
  type Operation,
  type OperationTag,
  type Recorder,
  type RecorderOptions,
  type StepOf,
} from "./recorder.ts";
export { apiRouteOf, recordingFetch } from "./requests.ts";
