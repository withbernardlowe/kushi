// The Diagnostic Log (診斷紀錄, ADR 0019): what an event is, how one is
// recorded, and how it may leave the device.
export {
  type About,
  type DiagnosticEvent,
  type Envelope,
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
  type DiagnosticId,
  diagnosticId,
  type ErrorTag,
  errorTagOf,
  fileAt,
  folderAt,
  type RecordedPath,
  type SentPath,
  type SourceFile,
  STACK_FRAMES,
  type StackFrame,
  stackFrame,
} from "./field.ts";
export {
  diagnosticsPaths,
  OPERATION_HEADER,
  parsePathKeyBody,
  type PathKeyBody,
  REQUEST_HEADER,
} from "./http.ts";
export { API_ROUTES, MCP_TOOLS, SERVER_ROUTES, type ServerRoute } from "./kinds/server-request.ts";
export { createMemoryRecorder, type MemoryRecorder } from "./memory-recorder.ts";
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
