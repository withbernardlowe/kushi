// The sync layer: the protocol between Kushi and a Kushi server, the
// adapters' capabilities, and an in-memory server for tests. The contract
// (`protocol-contract.ts`) is imported from its own module, as it needs Vitest.
export type {
  BatchNote,
  Capabilities,
  CommitChange,
  ExtendedCapabilities,
  HistoryEntry,
  SearchHit,
  ServerMoveError,
  Unsubscribe,
  VaultAdapter,
} from "./capabilities.ts";
export { applyChanges } from "./file-list.ts";
export { createMemoryServerVault, type MemoryServerSeed } from "./memory-server.ts";
export {
  API_VERSION,
  type ChangeEvent,
  type ChangeReason,
  type Changes,
  checkApiVersion,
  type ContentHash,
  type Cursor,
  type ErrorCode,
  Forbidden,
  IncompatibleApiVersion,
  type ListedFile,
  type ListedFolder,
  type ListEntry,
  type Listing,
  type ReadFile,
  type RequestError,
  ServerUnreachable,
  type ServerVault,
  type ServerVersion,
  VersionConflict,
  type Written,
} from "./protocol.ts";
