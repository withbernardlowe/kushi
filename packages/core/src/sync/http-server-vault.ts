// The sync protocol over HTTP: a `ServerVault` that talks to a Kushi server's
// API with a bearer token. The app and the CLI use it, and the server's tests
// run the protocol contract through it against the real Worker. The wire
// format (paths, headers, error bodies) is defined here, next to the client,
// so the server answers in the shape this code reads.
import {
  type AsyncResult,
  err,
  fromPromise,
  ok,
  type Result,
  unreachable,
  tryCatch,
} from "../lib/result/index.ts";
import { decodeUtf8, encodeUtf8 } from "../lib/utf8/index.ts";
import { sha256Hex } from "../lib/sha256/index.ts";
import {
  AlreadyExists,
  FileNotFound,
  FolderNotEmpty,
  type NotePath,
  parseNotePath,
} from "../core/vault/index.ts";
import {
  type ActivityActor,
  type ActivityEntry,
  type ActivityEvent,
  type ActivityPage,
  type ActivityQuery,
  API_VERSION,
  type ChangeEvent,
  type Changes,
  type ContentHash,
  CursorExpired,
  type ErrorCode,
  Forbidden,
  Unauthenticated,
  IncompatibleApiVersion,
  type ListEntry,
  type Listing,
  type HistoryVersion,
  IMPORT_FAILED_LISTED,
  type ImportFailedReason,
  type ImportFailure,
  type ReadNote,
  type Report,
  type ReportEvent,
  type ResolvedHow,
  type WithModifiedAt,
  type Moved,
  NoThumbnail,
  NotInTrash,
  type RequestError,
  ServerFailed,
  ServerUnreachable,
  type ServerVault,
  TooLarge,
  type TrashedFile,
  type UnsyncedReason,
  type Untrashed,
  VersionConflict,
  type Written,
} from "./protocol.ts";
import type { SearchHit, SearchMatch } from "./search.ts";
import { isRecord } from "../lib/record/index.ts";

/** The request header naming the protocol version the client speaks. */
export const API_VERSION_HEADER = "Kushi-Api-Version";
/** The response header of a read: the file's version. */
export const VERSION_HEADER = "Kushi-Version";
/**
 * The SHA-256 of a file's bytes (`ContentHash`): a response header of a read,
 * and a request header of an upload (PUT files). An upload without it is held
 * to `SizeLimits.unhashedUpload`; one whose content does not match it is
 * refused with hash_mismatch.
 */
export const HASH_HEADER = "Kushi-Hash";

/** The body of an error response. */
export type ErrorBody = {
  readonly error: ErrorCode;
  /** version_conflict: the version the file is at now. */
  readonly current?: string;
  /** incompatible_api_version: the version the server speaks. */
  readonly server?: number;
  /** not_found and already_exists of a move: the path, `from` or `to`, the error is about. */
  readonly path?: string;
  /** forbidden, within reach: the ability (能力) the credential lacks. */
  readonly missing?: "read" | "append" | "write";
  /** no_thumbnail: the hash of the file's content. */
  readonly hash?: string;
  /** too_large: the most the server takes, in bytes. */
  readonly limit?: number;
  /** Why, in words, for whoever reads the response: too_large of an upload without a hash. */
  readonly message?: string;
};

/** The body of a move: `POST` to `apiPaths.move`. */
export type MoveBody = {
  readonly from: string;
  readonly to: string;
  readonly links: "rewrite" | "keep";
  readonly expected?: string;
};

/**
 * The body of an append: the text, and the heading (`# records`) of the
 * section it goes at the end of; without one it goes at the end of the note.
 */
export type AppendBody = { readonly heading?: string; readonly text: string };

/** What an append did: the note's new version and hash, and whether it made the note or the heading. */
export type AppendResult = {
  readonly version: string;
  readonly hash: string;
  readonly created: boolean;
  readonly headingAdded: boolean;
};

/** A vault on a server, as `GET /api/vaults` lists it. */
export type VaultSummary = { readonly id: string; readonly name: string };

const vaultPath = (vault: string) => `/api/vaults/${encodeURIComponent(vault)}`;

/** The URLs of the API, relative to the server's origin. */
export const apiPaths = {
  /**
   * POST: a ticket for one live connection (`live`), as `LiveTicket`. With
   * the cursor the connection will follow from, refused with
   * cursor_expired when the vault does not know it.
   */
  liveTicket: (vault: string, cursor?: string) =>
    `${vaultPath(vault)}/live${cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`}`,
  /**
   * The WebSocket that pushes the vault's changes. A browser cannot send a
   * bearer token with a WebSocket, so the socket shows a ticket instead:
   * short-lived, good for one connection, got with the token.
   */
  live: (vault: string, ticket: string, cursor: string) =>
    `/live/vaults/${encodeURIComponent(vault)}?ticket=${encodeURIComponent(ticket)}&cursor=${encodeURIComponent(cursor)}`,
  vaults: "/api/vaults",
  list: (vault: string) => `${vaultPath(vault)}/list`,
  changes: (vault: string, cursor: string) =>
    `${vaultPath(vault)}/changes?cursor=${encodeURIComponent(cursor)}`,
  /**
   * GET, PUT, DELETE: the file at `path`. A PUT that creates a conflict copy
   * (衝突副本) says of which file with `conflictOf`; a server that does not
   * know it ignores it.
   */
  file: (vault: string, path: string, conflictOf?: string) =>
    `${vaultPath(vault)}/files?path=${encodeURIComponent(path)}${conflictOf === undefined ? "" : `&conflictOf=${encodeURIComponent(conflictOf)}`}`,
  /**
   * GET: the thumbnail (縮圖) of the image at `path`, a WebP, with the image's
   * hash in `HASH_HEADER`; 404 no_thumbnail, with the hash of the file's
   * content, when it has none, and 503 when it cannot be made now.
   */
  thumbnail: (vault: string, path: string) =>
    `${vaultPath(vault)}/thumbnail?path=${encodeURIComponent(path)}`,
  folder: (vault: string, path: string) =>
    `${vaultPath(vault)}/folders?path=${encodeURIComponent(path)}`,
  /**
   * A batch read: POSTed with the body `{ "paths": [...] }`, answered with
   * one JSON `ReadNote` per line (NDJSON), streamed as the server reads them.
   */
  notes: (vault: string) => `${vaultPath(vault)}/notes`,
  move: (vault: string) => `${vaultPath(vault)}/move`,
  /**
   * POST: appends to a note (追加), the body an `AppendBody`, answering an
   * `AppendResult`: 201 when it created the note, else 200.
   */
  append: (vault: string, path: string) =>
    `${vaultPath(vault)}/append?path=${encodeURIComponent(path)}`,
  search: (vault: string, query: string) =>
    `${vaultPath(vault)}/search?q=${encodeURIComponent(query)}`,
  /** GET: the file's history, as `{ versions }`. */
  history: (vault: string, path: string) =>
    `${vaultPath(vault)}/history?path=${encodeURIComponent(path)}`,
  /** GET: a version's bytes, with its hash in `HASH_HEADER`. POST with If-Match: restores it. */
  version: (vault: string, path: string, id: string) =>
    `${vaultPath(vault)}/version?path=${encodeURIComponent(path)}&id=${encodeURIComponent(id)}`,
  /** GET: the files in the trash, as `{ files }`. */
  trash: (vault: string) => `${vaultPath(vault)}/trash`,
  /** POST: puts a file back from the trash, answering an `Untrashed`. */
  untrash: (vault: string, id: string) => `${vaultPath(vault)}/trash?id=${encodeURIComponent(id)}`,
  /** POST: logs reports (回報), the body `{ "reports": [...] }`, answering 204. */
  reports: (vault: string) => `${vaultPath(vault)}/reports`,
  /** GET: a page of the activity log (活動紀錄), as an `ActivityPage`. */
  activity: (vault: string, query: ActivityQuery = {}) => {
    const search = [
      ...(query.before === undefined ? [] : [`before=${encodeURIComponent(query.before)}`]),
      ...(query.limit === undefined ? [] : [`limit=${query.limit}`]),
      ...(query.problems === true ? ["problems=1"] : []),
    ].join("&");
    return `${vaultPath(vault)}/activity${search === "" ? "" : `?${search}`}`;
  },
} as const;

/** The body of a ticket for a live connection. */
export type LiveTicket = { readonly ticket: string };

/** What an open WebSocket calls: each text message, and its closing. */
export type SocketHandlers = {
  readonly message: (data: string) => void;
  readonly closed: () => void;
};

/** An open WebSocket. */
export type LiveSocket = { readonly close: () => void };

/**
 * Opens a WebSocket to `url`: resolves once it is open, or with undefined
 * when it could not be opened.
 */
export type OpenSocket = (url: string, handlers: SocketHandlers) => Promise<LiveSocket | undefined>;

/** The parts of the standard `WebSocket` (browsers, Node, Workers) `standardSockets` uses. */
type StandardWebSocket = {
  addEventListener(type: "open" | "close" | "error", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  close(): void;
};

/** Opens sockets with the standard `WebSocket` class, such as `globalThis.WebSocket`. */
export const standardSockets =
  (WebSocketClass: new (url: string) => StandardWebSocket): OpenSocket =>
  (url, handlers) =>
    new Promise((resolve) => {
      const socket = new WebSocketClass(url);
      let open = false;
      socket.addEventListener("open", () => {
        open = true;
        resolve({ close: () => socket.close() });
      });
      socket.addEventListener("message", (event) => {
        if (typeof event.data === "string") handlers.message(event.data);
      });
      socket.addEventListener("close", () => {
        if (open) handlers.closed();
        else resolve(undefined);
      });
    });

// `fetch` as this client uses it. @kushi/core has no DOM or Workers types, so
// the shape is spelled out; the global `fetch` of a browser, Node or a Worker
// fits it.
export type HttpInit = {
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: Uint8Array<ArrayBuffer> | string;
  /** Lets the request go on after its page is gone, in a browser; its body is at most 64 KB. */
  readonly keepalive?: boolean;
};
export type HttpResponse = {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
  json(): Promise<unknown>;
};
export type Fetch = (url: string, init: HttpInit) => Promise<HttpResponse>;

export type HttpServerVaultOptions = {
  /** The server's origin, such as `https://kushi.example.com`. */
  readonly server: string;
  /** The vault's ID on that server. */
  readonly vault: string;
  /** The access token to send; called before each request, so it may refresh. */
  readonly accessToken: () => Promise<string>;
  readonly fetch: Fetch;
  /** The protocol version to claim; tests set another to see the server refuse it. */
  readonly apiVersion?: number;
  /** Opens the WebSocket of `subscribe`; without it, subscribing fails with ServerUnreachable. */
  readonly openSocket?: OpenSocket;
  /**
   * Hashes what an upload sends, for its `Kushi-Hash`. `@kushi/core`'s
   * pure-JS SHA-256 by default; the app and the CLI pass a native one, so a
   * large attachment does not hold the main thread.
   */
  readonly hash?: (content: Uint8Array<ArrayBuffer>) => Promise<ContentHash>;
};

// Parsing what the server sends --------------------------------------------

const stringAt = (record: Record<string, unknown>, key: string): string | undefined => {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
};

const pathAt = (record: Record<string, unknown>, key: string): NotePath | undefined => {
  const raw = stringAt(record, key);
  if (raw === undefined) return undefined;
  const parsed = parseNotePath(raw);
  return parsed._tag === "Ok" ? parsed.value : undefined;
};

/** The modification time in `record`, when it has one: a server from before it sends none. */
const modifiedIn = (record: Record<string, unknown>): WithModifiedAt => {
  const modifiedAt = record["modifiedAt"];
  return typeof modifiedAt === "number" ? { modifiedAt } : {};
};

const parseEntry = (value: unknown): ListEntry | undefined => {
  if (!isRecord(value)) return undefined;
  const path = pathAt(value, "path");
  if (path === undefined) return undefined;
  if (value["kind"] === "folder") return { kind: "folder", path };
  const version = stringAt(value, "version");
  const hash = stringAt(value, "hash");
  if (value["kind"] !== "file" || version === undefined || hash === undefined) return undefined;
  return { kind: "file", path, version, hash, ...modifiedIn(value) };
};

/** An entry of the file list as JSON gives it back; undefined when it is not one. */
export const parseListEntry = parseEntry;

const parseEntries = (value: unknown): ListEntry[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const entries = value.map(parseEntry);
  return entries.every((entry) => entry !== undefined) ? entries : undefined;
};

const parseWritten = (value: unknown): Written | undefined => {
  if (!isRecord(value)) return undefined;
  const version = stringAt(value, "version");
  const hash = stringAt(value, "hash");
  return version === undefined || hash === undefined
    ? undefined
    : { version, hash, ...modifiedIn(value) };
};

const parseMoved = (value: unknown): Moved | undefined => {
  if (!isRecord(value) || !Array.isArray(value["rewritten"])) return undefined;
  const rewritten = value["rewritten"].map((note: unknown) => {
    if (!isRecord(note)) return undefined;
    const path = pathAt(note, "path");
    const written = parseWritten(note);
    return path === undefined || written === undefined ? undefined : { path, ...written };
  });
  return rewritten.every((note) => note !== undefined) ? { rewritten } : undefined;
};

const parseVersions = (value: unknown): HistoryVersion[] | undefined => {
  if (!isRecord(value) || !Array.isArray(value["versions"])) return undefined;
  const versions = value["versions"].map((each: unknown) => {
    if (!isRecord(each)) return undefined;
    const id = stringAt(each, "id");
    const hash = stringAt(each, "hash");
    const savedAt = each["savedAt"];
    if (id === undefined || hash === undefined || typeof savedAt !== "number") return undefined;
    return { id, savedAt, hash };
  });
  return versions.every((version) => version !== undefined) ? versions : undefined;
};

const parseTrash = (value: unknown): TrashedFile[] | undefined => {
  if (!isRecord(value) || !Array.isArray(value["files"])) return undefined;
  const files = value["files"].map((each: unknown) => {
    if (!isRecord(each)) return undefined;
    const id = stringAt(each, "id");
    const path = pathAt(each, "path");
    const hash = stringAt(each, "hash");
    const deletedAt = each["deletedAt"];
    if (id === undefined || path === undefined || hash === undefined) return undefined;
    return typeof deletedAt === "number" ? { id, path, deletedAt, hash } : undefined;
  });
  return files.every((file) => file !== undefined) ? files : undefined;
};

const parseUntrashed = (value: unknown): Untrashed | undefined => {
  const written = parseWritten(value);
  const path = isRecord(value) ? pathAt(value, "path") : undefined;
  return written === undefined || path === undefined ? undefined : { path, ...written };
};

const parseActivityActor = (value: unknown): ActivityActor | undefined => {
  if (!isRecord(value)) return undefined;
  const kind = value["kind"];
  if (kind !== "device" && kind !== "integrationKey") return undefined;
  const name = stringAt(value, "name");
  return name === undefined ? { kind } : { kind, name };
};

const parseFileOrFolder = (value: unknown): "file" | "folder" | undefined =>
  value === "file" || value === "folder" ? value : undefined;

/** How many of something: a whole number, not negative. */
const countAt = (record: Record<string, unknown>, key: string): number | undefined => {
  const number = record[key];
  return typeof number === "number" && Number.isSafeInteger(number) && number >= 0
    ? number
    : undefined;
};

/** A file too large for the server, `size` bytes over `limit`, as JSON gives it. */
const parseTooLarge = (
  value: Record<string, unknown>,
): Extract<UnsyncedReason, { _tag: "TooLarge" }> | undefined => {
  const size = countAt(value, "size");
  const limit = countAt(value, "limit");
  return size === undefined || limit === undefined ? undefined : { _tag: "TooLarge", size, limit };
};

const parseUnsyncedReason = (value: unknown): UnsyncedReason | undefined => {
  if (!isRecord(value)) return undefined;
  switch (value["_tag"]) {
    case "TooLarge":
      return parseTooLarge(value);
    case "ServerFailed": {
      const status = countAt(value, "status");
      return status === undefined ? undefined : { _tag: "ServerFailed", status };
    }
    case "ChangedElsewhere":
      return { _tag: "ChangedElsewhere" };
    default:
      return undefined;
  }
};

/** The longest folder name a report of a file not synced tells. */
const KEPT_IN_MAX = 255;

const parseImportFailedReason = (value: unknown): ImportFailedReason | undefined => {
  if (!isRecord(value)) return undefined;
  switch (value["_tag"]) {
    case "TooLarge":
      return parseTooLarge(value);
    case "Unreadable":
    case "Exists":
    case "WriteFailed":
      return { _tag: value["_tag"] };
    default:
      return undefined;
  }
};

const parseImportFailure = (value: unknown): ImportFailure | undefined => {
  if (!isRecord(value)) return undefined;
  const path = pathAt(value, "path");
  const reason = parseImportFailedReason(value["reason"]);
  return path === undefined || reason === undefined ? undefined : { path, reason };
};

/** An import's report as JSON gives it; undefined when it is not one. */
const parseImported = (value: Record<string, unknown>): ReportEvent | undefined => {
  const imported = countAt(value, "imported");
  const notImported = countAt(value, "notImported");
  const listed = value["failed"];
  if (imported === undefined || notImported === undefined || !Array.isArray(listed)) {
    return undefined;
  }
  if (listed.length > Math.min(notImported, IMPORT_FAILED_LISTED)) return undefined;
  const failed = listed.flatMap((each: unknown) => {
    const failure = parseImportFailure(each);
    return failure === undefined ? [] : [failure];
  });
  if (failed.length !== listed.length) return undefined;
  const event = { type: "imported", imported, notImported, failed } as const;
  if (value["folder"] === undefined) return event;
  const folder = pathAt(value, "folder");
  return folder === undefined ? undefined : { ...event, folder };
};

const RESOLVED_HOWS: readonly unknown[] = [
  "synced",
  "excluded",
  "deleted",
  "reasonChanged",
] satisfies readonly ResolvedHow[];

const isResolvedHow = (value: unknown): value is ResolvedHow => RESOLVED_HOWS.includes(value);

/**
 * What a client reported (回報), as JSON gives it; undefined when it is not
 * one, or of a kind this code does not know.
 */
const parseReportEvent = (value: unknown): ReportEvent | undefined => {
  if (!isRecord(value)) return undefined;
  if (value["type"] === "imported") return parseImported(value);
  const path = pathAt(value, "path");
  if (path === undefined) return undefined;
  switch (value["type"]) {
    case "unsynced": {
      const reason = parseUnsyncedReason(value["reason"]);
      const keptIn = value["keptIn"];
      if (reason === undefined) return undefined;
      if (keptIn === undefined) return { type: "unsynced", path, reason };
      if (typeof keptIn !== "string" || keptIn.length > KEPT_IN_MAX) return undefined;
      return { type: "unsynced", path, reason, keptIn };
    }
    case "resolved": {
      const how = value["how"];
      if (!isResolvedHow(how)) return undefined;
      return { type: "resolved", path, how };
    }
    default:
      return undefined;
  }
};

/** The longest report ID a server takes. */
const REPORT_ID_MAX = 100;

/**
 * A report as a client sends it in JSON; undefined when it is not one, or
 * of a kind this code does not know, which a server leaves out.
 */
export const parseReport = (value: unknown): Report | undefined => {
  if (!isRecord(value)) return undefined;
  const id = stringAt(value, "id");
  const at = value["at"];
  const event = parseReportEvent(value["event"]);
  if (id === undefined || id === "" || id.length > REPORT_ID_MAX) return undefined;
  if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0) return undefined;
  return event === undefined ? undefined : { id, at, event };
};

const parseActivityEvent = (value: unknown): ActivityEvent | undefined => {
  if (!isRecord(value)) return undefined;
  switch (value["type"]) {
    case "unsynced":
    case "resolved":
    case "imported":
      return parseReportEvent(value);
    case "create":
    case "delete": {
      const path = pathAt(value, "path");
      const kind = parseFileOrFolder(value["kind"]);
      if (path === undefined || kind === undefined) return undefined;
      return { type: value["type"], kind, path };
    }
    case "write": {
      const path = pathAt(value, "path");
      const reason = value["reason"];
      if (path === undefined || (reason !== "edit" && reason !== "renameLinks")) return undefined;
      return { type: "write", path, reason };
    }
    case "moveFile":
    case "moveFolder": {
      const from = pathAt(value, "from");
      const to = pathAt(value, "to");
      if (from === undefined || to === undefined) return undefined;
      const listed = value["rewritten"];
      if (listed === undefined) return { type: value["type"], from, to };
      if (!Array.isArray(listed)) return undefined;
      const rewritten = listed.flatMap((each: unknown) => {
        const parsed = typeof each === "string" ? parseNotePath(each) : undefined;
        return parsed?._tag === "Ok" ? [parsed.value] : [];
      });
      if (rewritten.length !== listed.length) return undefined;
      return { type: value["type"], from, to, rewritten };
    }
    case "conflictCopy": {
      const path = pathAt(value, "path");
      const from = pathAt(value, "from");
      if (path === undefined || from === undefined) return undefined;
      return { type: "conflictCopy", path, from };
    }
    default:
      return undefined;
  }
};

const parseActivityEntry = (value: unknown): ActivityEntry | undefined => {
  if (!isRecord(value)) return undefined;
  const id = stringAt(value, "id");
  const at = value["at"];
  const actor = parseActivityActor(value["actor"]);
  const event = parseActivityEvent(value["event"]);
  const since = value["since"];
  if (id === undefined || typeof at !== "number") return undefined;
  if (since !== undefined && typeof since !== "number") return undefined;
  if (actor === undefined || event === undefined) return undefined;
  return since === undefined ? { id, at, actor, event } : { id, at, since, actor, event };
};

/**
 * A page of the activity log as JSON gives it back; undefined when it is
 * not one. An entry of a kind this client does not know yet is left out,
 * so a newer server can log more kinds.
 */
const parseActivityPage = (value: unknown): ActivityPage | undefined => {
  if (!isRecord(value) || !Array.isArray(value["entries"])) return undefined;
  const entries = value["entries"].flatMap((each: unknown) => {
    const entry = parseActivityEntry(each);
    return entry === undefined ? [] : [entry];
  });
  const next = stringAt(value, "next");
  // A server from before problems were counted has none to count.
  const counted = value["problems"];
  const problems = typeof counted === "number" && Number.isSafeInteger(counted) ? counted : 0;
  return next === undefined ? { entries, problems } : { entries, next, problems };
};

/** A change event as JSON gives it back; undefined when it is not one. */
export const parseChangeEvent = (value: unknown): ChangeEvent | undefined => {
  if (!isRecord(value)) return undefined;
  switch (value["type"]) {
    case "write": {
      const path = pathAt(value, "path");
      const written = parseWritten(value);
      const reason = value["reason"];
      if (path === undefined || written === undefined) return undefined;
      if (reason !== "edit" && reason !== "renameLinks") return undefined;
      return { type: "write", path, ...written, reason };
    }
    case "create": {
      const entry = parseEntry(value["entry"]);
      if (entry === undefined) return undefined;
      const conflictOf = pathAt(value, "conflictOf");
      return conflictOf === undefined
        ? { type: "create", entry }
        : { type: "create", entry, conflictOf };
    }
    case "delete": {
      const path = pathAt(value, "path");
      return path === undefined ? undefined : { type: "delete", path };
    }
    case "moveFile":
    case "moveFolder": {
      const from = pathAt(value, "from");
      const to = pathAt(value, "to");
      if (from === undefined || to === undefined) return undefined;
      return { type: value["type"], from, to };
    }
    default:
      return undefined;
  }
};

const parseReadNote = (value: unknown): ReadNote | undefined => {
  if (!isRecord(value)) return undefined;
  const path = pathAt(value, "path");
  const text = stringAt(value, "text");
  const written = parseWritten(value);
  return path === undefined || text === undefined || written === undefined
    ? undefined
    : { path, text, ...written };
};

/** The notes of a batch read's NDJSON body; undefined when a line is not one. */
const parseReadNotes = (body: string): ReadNote[] | undefined => {
  const notes: ReadNote[] = [];
  for (const line of body.split("\n")) {
    if (line.trim() === "") continue;
    const value = tryCatch(
      (): unknown => JSON.parse(line),
      (cause) => new ServerUnreachable(cause),
    );
    const note = value._tag === "Ok" ? parseReadNote(value.value) : undefined;
    if (note === undefined) return undefined;
    notes.push(note);
  }
  return notes;
};

const parseMatch = (value: unknown): SearchMatch | undefined => {
  if (!isRecord(value)) return undefined;
  const line = value["line"];
  const text = stringAt(value, "text");
  return typeof line === "number" && text !== undefined ? { line, text } : undefined;
};

const parseHit = (value: unknown): SearchHit | undefined => {
  if (!isRecord(value)) return undefined;
  const path = pathAt(value, "path");
  const count = value["count"];
  const raw = value["matches"];
  if (path === undefined || typeof count !== "number" || !Array.isArray(raw)) return undefined;
  const matches = raw.map(parseMatch);
  return matches.every((match) => match !== undefined) ? { path, count, matches } : undefined;
};

/** A search's answer as JSON gives it back: `{ hits }`; undefined when it is not one. */
export const parseSearchHits = (value: unknown): SearchHit[] | undefined => {
  if (!isRecord(value) || !Array.isArray(value["hits"])) return undefined;
  const hits = value["hits"].map(parseHit);
  return hits.every((hit) => hit !== undefined) ? hits : undefined;
};

const parseListing = (value: unknown): Listing | undefined => {
  if (!isRecord(value)) return undefined;
  const entries = parseEntries(value["entries"]);
  const cursor = stringAt(value, "cursor");
  return entries === undefined || cursor === undefined ? undefined : { entries, cursor };
};

const parseChanges = (value: unknown): Changes | undefined => {
  if (!isRecord(value) || !Array.isArray(value["changes"])) return undefined;
  const changes = value["changes"].map(parseChangeEvent);
  const cursor = stringAt(value, "cursor");
  if (cursor === undefined || !changes.every((event) => event !== undefined)) return undefined;
  return { changes, cursor };
};

const parseTicket = (value: unknown): LiveTicket | undefined => {
  const ticket = isRecord(value) ? stringAt(value, "ticket") : undefined;
  return ticket === undefined ? undefined : { ticket };
};

/** A pushed message: changes, or undefined when it is not the protocol. */
const parsePushed = (data: string): Changes | undefined => {
  const json = tryCatch(
    (): unknown => JSON.parse(data),
    () => undefined,
  );
  return json._tag === "Ok" ? parseChanges(json.value) : undefined;
};

const ERROR_CODES: readonly ErrorCode[] = [
  "version_conflict",
  "already_exists",
  "not_found",
  "not_in_trash",
  "no_such_route",
  "no_thumbnail",
  "folder_not_empty",
  "forbidden",
  "incompatible_api_version",
  "cursor_expired",
  "too_large",
  "hash_mismatch",
];
const isErrorCode = (value: unknown): value is ErrorCode =>
  ERROR_CODES.some((code) => code === value);

const parseErrorBody = (value: unknown): ErrorBody | undefined => {
  if (!isRecord(value) || !isErrorCode(value["error"])) return undefined;
  const current = stringAt(value, "current");
  const server = value["server"];
  const path = stringAt(value, "path");
  const hash = stringAt(value, "hash");
  const limit = value["limit"];
  return {
    error: value["error"],
    ...(current === undefined ? {} : { current }),
    ...(typeof server === "number" ? { server } : {}),
    ...(path === undefined ? {} : { path }),
    ...(hash === undefined ? {} : { hash }),
    ...(typeof limit === "number" ? { limit } : {}),
  };
};

/** The JSON body of a response, parsed by `parse`; ServerUnreachable when it is not that. */
const bodyOf = async <T>(
  response: HttpResponse,
  parse: (value: unknown) => T | undefined,
): AsyncResult<T, ServerUnreachable> => {
  const json = await fromPromise(
    () => response.json(),
    (cause) => new ServerUnreachable(cause),
  );
  if (json._tag === "Err") return json;
  const parsed = parse(json.value);
  return parsed === undefined
    ? err(new ServerUnreachable(`Not the protocol: ${JSON.stringify(json.value)}`))
    : ok(parsed);
};

// The client ---------------------------------------------------------------

/** An error response whose code is particular to the request. */
type Refusal = { readonly _tag: "Refusal"; readonly body: ErrorBody };

/** An error code the request at hand cannot have: the server broke the protocol. */
const unexpected = (body: ErrorBody) => new ServerUnreachable(`Unexpected error: ${body.error}`);

// What an error body stands for, request by request, for the file or folder at `path`.
const readError = (path: NotePath, body: ErrorBody) =>
  body.error === "not_found" ? new FileNotFound(path) : unexpected(body);
/** A server from before thumbnails has no such route: that is no thumbnail, not a failure. */
const thumbnailError = (path: NotePath, body: ErrorBody) => {
  if (body.error === "no_such_route") return new NoThumbnail(path);
  if (body.error !== "no_thumbnail") return readError(path, body);
  return body.hash === undefined ? unexpected(body) : new NoThumbnail(path, body.hash);
};
const writeError = (path: NotePath, body: ErrorBody) =>
  body.error === "version_conflict"
    ? new VersionConflict(path, body.current ?? "")
    : body.error === "not_found"
      ? new FileNotFound(path)
      : unexpected(body);
const createError = (path: NotePath, body: ErrorBody) =>
  body.error === "already_exists"
    ? new AlreadyExists(path)
    : body.error === "not_found"
      ? new FileNotFound(path)
      : unexpected(body);
/** An upload's error: the file is too large, or what `map` reads. A too_large without its limit is not the protocol. */
const uploadError =
  <E>(map: (path: NotePath, body: ErrorBody) => E) =>
  (path: NotePath, body: ErrorBody) =>
    body.error !== "too_large"
      ? map(path, body)
      : body.limit === undefined
        ? unexpected(body)
        : new TooLarge(path, body.limit);
/** A move's error: about `from` unless the body names the path. */
const moveError = (from: NotePath, body: ErrorBody) => {
  const path = body.path === undefined ? from : pathAt(body, "path");
  if (path === undefined) return unexpected(body);
  switch (body.error) {
    case "version_conflict":
      return new VersionConflict(path, body.current ?? "");
    case "not_found":
      return new FileNotFound(path);
    case "already_exists":
      return new AlreadyExists(path);
    case "not_in_trash":
    case "no_such_route":
    case "no_thumbnail":
    case "folder_not_empty":
    case "forbidden":
    case "incompatible_api_version":
    case "cursor_expired":
    case "too_large":
    case "hash_mismatch":
      return unexpected(body);
    default:
      return unreachable(body.error);
  }
};
/** Putting back from the trash: not in it, or about the path it goes back to, which the body names. */
const untrashError = (id: string, body: ErrorBody) => {
  if (body.error === "not_in_trash") return new NotInTrash(id);
  const path = pathAt(body, "path");
  if (path === undefined) return unexpected(body);
  return body.error === "already_exists"
    ? new AlreadyExists(path)
    : body.error === "not_found"
      ? new FileNotFound(path)
      : unexpected(body);
};
const deleteFolderError = (path: NotePath, body: ErrorBody) =>
  body.error === "folder_not_empty"
    ? new FolderNotEmpty(path)
    : body.error === "not_found"
      ? new FileNotFound(path)
      : unexpected(body);

/**
 * A vault on a Kushi server, over its HTTP API. Every request carries the
 * bearer token and the protocol version; a failure to reach the server, or
 * an answer that is not the protocol, is ServerUnreachable; a 5xx answer is
 * ServerFailed.
 */
export const createHttpServerVault = (options: HttpServerVaultOptions): ServerVault => {
  const client = options.apiVersion ?? API_VERSION;
  const vault = options.vault;
  const hashOf = options.hash ?? (async (content: Uint8Array<ArrayBuffer>) => sha256Hex(content));

  /**
   * Sends a request. Ok with the response when it succeeded; the errors any
   * request can have as RequestError; any other error response as a Refusal.
   */
  const request = async (
    method: string,
    url: string,
    extra: { headers?: Record<string, string>; body?: Uint8Array<ArrayBuffer> | string } = {},
  ): AsyncResult<HttpResponse, RequestError | Refusal> => {
    const token = await options.accessToken();
    const sent = await fromPromise(
      () =>
        options.fetch(`${options.server}${url}`, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            [API_VERSION_HEADER]: String(client),
            ...extra.headers,
          },
          ...(extra.body === undefined ? {} : { body: extra.body }),
        }),
      (cause) => new ServerUnreachable(cause),
    );
    if (sent._tag === "Err") return sent;
    const response = sent.value;
    if (response.status >= 200 && response.status < 300) return ok(response);
    // A token that is missing, expired or revoked.
    if (response.status === 401) return err(new Unauthenticated());
    // The server failed on this request: it can be reached all the same.
    if (response.status >= 500) return err(new ServerFailed(response.status));
    const body = await bodyOf(response, parseErrorBody);
    if (body._tag === "Err") return body;
    const code = body.value.error;
    if (code === "forbidden") return err(new Forbidden());
    if (code === "incompatible_api_version") {
      return err(new IncompatibleApiVersion(body.value.server ?? 0, client));
    }
    return err({ _tag: "Refusal", body: body.value });
  };

  /** A request's own errors, as `map` reads them for `path`. */
  const about = <T, E>(
    path: NotePath,
    result: Result<T, RequestError | Refusal>,
    map: (path: NotePath, body: ErrorBody) => E,
  ): Result<T, RequestError | E> => {
    if (result._tag === "Ok") return result;
    const error = result.error;
    return error._tag === "Refusal" ? err(map(path, error.body)) : err(error);
  };

  /** A request that has no errors of its own: a Refusal is not the protocol. */
  const plain = <T>(result: Result<T, RequestError | Refusal>): Result<T, RequestError> => {
    if (result._tag === "Ok") return result;
    const error = result.error;
    return error._tag === "Refusal" ? err(unexpected(error.body)) : err(error);
  };

  /** A request that follows the change log from `cursor`: its one error is CursorExpired. */
  const followingFrom = <T>(
    cursor: string,
    result: Result<T, RequestError | Refusal>,
  ): Result<T, CursorExpired | RequestError> => {
    if (result._tag === "Ok") return result;
    const error = result.error;
    if (error._tag !== "Refusal") return err(error);
    return error.body.error === "cursor_expired"
      ? err(new CursorExpired(cursor))
      : err(unexpected(error.body));
  };

  /** The body of a successful response, parsed. */
  const parsed = async <T, E>(
    result: Result<HttpResponse, E>,
    parse: (value: unknown) => T | undefined,
  ): AsyncResult<T, E | ServerUnreachable> =>
    result._tag === "Err" ? result : bodyOf(result.value, parse);

  /** Sends a request about the file or folder at `path`. */
  const send = async <E>(
    method: string,
    url: string,
    path: NotePath,
    map: (path: NotePath, body: ErrorBody) => E,
    extra: { headers?: Record<string, string>; body?: Uint8Array<ArrayBuffer> | string } = {},
  ) => about(path, await request(method, url, extra), map);

  return {
    apiVersion: async () => {
      const sent = await fromPromise(
        () => options.fetch(`${options.server}/.well-known/kushi`, { method: "GET", headers: {} }),
        (cause) => new ServerUnreachable(cause),
      );
      if (sent._tag === "Err") return sent;
      return bodyOf(sent.value, (value) => {
        const version = isRecord(value) ? value["apiVersion"] : undefined;
        return typeof version === "number" ? version : undefined;
      });
    },
    list: async () => parsed(plain(await request("GET", apiPaths.list(vault))), parseListing),
    changesSince: async (cursor) =>
      parsed(
        followingFrom(cursor, await request("GET", apiPaths.changes(vault, cursor))),
        parseChanges,
      ),
    subscribe: async (cursor, listener) => {
      const openSocket = options.openSocket;
      if (openSocket === undefined) {
        return err(new ServerUnreachable("This client cannot open a WebSocket."));
      }
      const ticket = await parsed(
        followingFrom(cursor, await request("POST", apiPaths.liveTicket(vault, cursor))),
        parseTicket,
      );
      if (ticket._tag === "Err") return ticket;
      const url = `${options.server.replace(/^http/, "ws")}${apiPaths.live(vault, ticket.value.ticket, cursor)}`;
      // Lost once, and never after being stopped.
      let ended = false;
      let socket: LiveSocket | undefined;
      const lose = () => {
        if (ended) return;
        ended = true;
        socket?.close();
        listener.lost();
      };
      const handlers: SocketHandlers = {
        message: (data) => {
          if (ended) return;
          const changes = parsePushed(data);
          // Something that is not the protocol: what comes next cannot be trusted either.
          if (changes === undefined) lose();
          else listener.changes(changes);
        },
        closed: lose,
      };
      socket = await openSocket(url, handlers);
      if (socket === undefined) return err(new ServerUnreachable(`Could not open ${url}`));
      if (ended) socket.close();
      const stop = () => {
        ended = true;
        socket?.close();
      };
      return ok(stop);
    },
    read: async (path) => {
      const response = await send("GET", apiPaths.file(vault, path), path, readError);
      if (response._tag === "Err") return response;
      const version = response.value.headers.get(VERSION_HEADER);
      const hash = response.value.headers.get(HASH_HEADER);
      if (version === null || hash === null) {
        return err(new ServerUnreachable("A read came without its version and hash."));
      }
      const bytes = await fromPromise(
        () => response.value.arrayBuffer(),
        (cause) => new ServerUnreachable(cause),
      );
      if (bytes._tag === "Err") return bytes;
      return ok({ content: new Uint8Array(bytes.value), version, hash });
    },
    thumbnail: async (path) => {
      const response = await send("GET", apiPaths.thumbnail(vault, path), path, thumbnailError);
      if (response._tag === "Err") return response;
      const hash = response.value.headers.get(HASH_HEADER);
      if (hash === null) return err(new ServerUnreachable("A thumbnail came without a hash."));
      const bytes = await fromPromise(
        () => response.value.arrayBuffer(),
        (cause) => new ServerUnreachable(cause),
      );
      return bytes._tag === "Err" ? bytes : ok({ content: new Uint8Array(bytes.value), hash });
    },
    readMany: async (paths) => {
      const response = plain(
        await request("POST", apiPaths.notes(vault), {
          headers: { "Content-Type": "application/json" },
          body: encodeUtf8(JSON.stringify({ paths })),
        }),
      );
      if (response._tag === "Err") return response;
      const bytes = await fromPromise(
        () => response.value.arrayBuffer(),
        (cause) => new ServerUnreachable(cause),
      );
      if (bytes._tag === "Err") return bytes;
      const text = decodeUtf8(new Uint8Array(bytes.value));
      const notes = text._tag === "Ok" ? parseReadNotes(text.value) : undefined;
      return notes === undefined
        ? err(new ServerUnreachable("A batch read came back as something else."))
        : ok(notes);
    },
    write: async (path, content, expected) =>
      parsed(
        await send("PUT", apiPaths.file(vault, path), path, uploadError(writeError), {
          headers: { "If-Match": expected, [HASH_HEADER]: await hashOf(content) },
          body: content,
        }),
        parseWritten,
      ),
    create: async (path, content, { conflictOf } = {}) =>
      parsed(
        await send("PUT", apiPaths.file(vault, path, conflictOf), path, uploadError(createError), {
          headers: { "If-None-Match": "*", [HASH_HEADER]: await hashOf(content) },
          body: content,
        }),
        parseWritten,
      ),
    createFolder: async (path) => {
      const response = await send("PUT", apiPaths.folder(vault, path), path, createError, {
        headers: { "If-None-Match": "*" },
      });
      return response._tag === "Err" ? response : ok(undefined);
    },
    deleteFile: async (path, expected) => {
      const response = await send("DELETE", apiPaths.file(vault, path), path, writeError, {
        headers: { "If-Match": expected },
      });
      return response._tag === "Err" ? response : ok(undefined);
    },
    deleteFolder: async (path) => {
      const response = await send("DELETE", apiPaths.folder(vault, path), path, deleteFolderError);
      return response._tag === "Err" ? response : ok(undefined);
    },
    move: async (from, to, how) => {
      const body: MoveBody = { from, to, ...how };
      return parsed(
        await send("POST", apiPaths.move(vault), from, moveError, {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
        parseMoved,
      );
    },
    search: async (query) =>
      parsed(plain(await request("GET", apiPaths.search(vault, query))), parseSearchHits),
    history: async (path) =>
      parsed(await send("GET", apiPaths.history(vault, path), path, readError), parseVersions),
    readVersion: async (path, id) => {
      const response = await send("GET", apiPaths.version(vault, path, id), path, readError);
      if (response._tag === "Err") return response;
      const hash = response.value.headers.get(HASH_HEADER);
      if (hash === null) return err(new ServerUnreachable("A version came without its hash."));
      const bytes = await fromPromise(
        () => response.value.arrayBuffer(),
        (cause) => new ServerUnreachable(cause),
      );
      return bytes._tag === "Err" ? bytes : ok({ content: new Uint8Array(bytes.value), hash });
    },
    restoreVersion: async (path, id, expected) =>
      parsed(
        await send("POST", apiPaths.version(vault, path, id), path, writeError, {
          headers: { "If-Match": expected },
        }),
        parseWritten,
      ),
    trash: async () => parsed(plain(await request("GET", apiPaths.trash(vault))), parseTrash),
    restoreTrashed: async (id) => {
      const response = await request("POST", apiPaths.untrash(vault, id));
      if (response._tag === "Err") {
        const error = response.error;
        return err(error._tag === "Refusal" ? untrashError(id, error.body) : error);
      }
      return bodyOf(response.value, parseUntrashed);
    },
    activity: async (query) =>
      parsed(plain(await request("GET", apiPaths.activity(vault, query))), parseActivityPage),
    report: async (reports) => {
      const response = plain(
        await request("POST", apiPaths.reports(vault), {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reports }),
        }),
      );
      return response._tag === "Err" ? response : ok(undefined);
    },
  };
};
