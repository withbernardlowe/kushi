import { field } from "../field.ts";

/** The API's routes, below `/api/vaults`, named as in their URLs. */
export const API_ROUTES = [
  /** `/api/vaults` itself. */
  "vaults",
  "list",
  "changes",
  "search",
  "files",
  "thumbnail",
  "folders",
  "live",
  "move",
  "notes",
  "history",
  "version",
  "trash",
  "append",
  "activity",
  "reports",
  "path-key",
] as const;

/** What a request asked the server for. */
export const SERVER_ROUTES = [
  ...API_ROUTES,
  /** An API route this server does not have. */
  "unknown",
  "mcp",
  /** The WebSocket that pushes a vault's changes. */
  "live-connection",
  // Signing in and granting access.
  "sign-in",
  "account",
  "authorize",
  "token",
  "register",
  /** What the server says about itself, for clients: `/.well-known/`, client documents. */
  "metadata",
  /** The app's static files, and everything else. */
  "app",
] as const;
export type ServerRoute = (typeof SERVER_ROUTES)[number];

/** The HTTP methods a device asks the API with. */
export const CLIENT_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const;
/** Those a server is asked with: a browser asks first (`OPTIONS`) whether it may from elsewhere. */
export const SERVER_METHODS = [...CLIENT_METHODS, "OPTIONS"] as const;

/** The tools of the server's MCP. */
export const MCP_TOOLS = [
  "list_vaults",
  "list_notes",
  "read_note",
  "read_file",
  "write_note",
  "create_note",
  "delete_note",
  "append_note",
  "search",
  "move",
  "note_history",
  "read_note_version",
  "restore_note_version",
  "list_trash",
  "restore_from_trash",
] as const;

/**
 * A request the server answered. An operation whose ID is the client's when
 * the request names one, so it joins what the device recorded of it.
 */
export const serverRequest = {
  route: field.oneOf(SERVER_ROUTES),
  method: field.optional(field.oneOf(SERVER_METHODS)),
  /** The HTTP status; 500 when the server failed on an exception. */
  status: field.optional(field.number),
  durationMs: field.number,
  /** Checking the credential and its reach, then doing what was asked. */
  steps: field.optional(field.steps(["authorize", "answer"])),
  /** The size of the request's body, in bytes, when the client said it. */
  requestBytes: field.optional(field.number),
  /** The client's ID of this request (`REQUEST_HEADER`). */
  request: field.optional(field.id),
  /** The file or folder it is about; for a move, where it was. */
  path: field.optional(field.path),
  /** For a move: where it goes. */
  to: field.optional(field.path),
  /** For MCP: the tool called. */
  tool: field.optional(field.oneOf(MCP_TOOLS)),
  /** For a tool: whether it did what was asked, said why not, or failed on an exception. */
  outcome: field.optional(field.oneOf(["ok", "refused", "failed"])),
};
