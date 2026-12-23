import { DurableObject } from "cloudflare:workers";
import { decodeUtf8, encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { SIZE_LIMITS } from "@kushi/core/sync/limits.ts";
import { taskStorePath } from "@kushi/core/core/tasks/task-store-path.ts";
import { panic, tryCatch } from "@kushi/core/lib/result/index.ts";
import { sha256Hex as sha256HexNow } from "@kushi/core/lib/sha256/index.ts";
import {
  foldersAbove,
  isNote,
  type NotePath,
  parseNotePath,
} from "@kushi/core/core/vault/index.ts";
import {
  appendToSection,
  type Heading,
  type MovePlan,
  type NoteToCheck,
  rewriteLinks,
} from "@kushi/core/editor/core/index.ts";
import { namesAMoveChanges, notesMovedBy, planServerMove } from "@kushi/core/sync/server-move.ts";
import {
  type AppendResult,
  type ErrorBody,
  parseChangeEvent,
  parseReport,
} from "@kushi/core/sync/http-server-vault.ts";
import {
  changesKeptSince,
  HISTORY_STEP_MS,
  keptSince,
  startsNewVersion,
} from "@kushi/core/sync/history.ts";
import {
  activityEventOf,
  activityId,
  activityPlace,
  isProblem,
  mergedActivity,
  newestFirst,
  type LoggedChange,
  type MergedChange,
} from "@kushi/core/sync/activity.ts";
import type {
  ChangeEvent,
  Changes,
  ContentHash,
  HistoryVersion,
  ListEntry,
  Listing,
  ReadNote,
  Report,
  Moved,
  MoveOptions,
  RewrittenNote,
  ServerVersion,
  TrashedFile,
  Untrashed,
  Written,
} from "@kushi/core/sync/protocol.ts";
import {
  characterCount,
  type SearchHit,
  searchNotes,
  TRIGRAM_LENGTH,
} from "@kushi/core/sync/search.ts";
import { parsePathKey, type PathKey } from "@kushi/core/sync/diagnostics/index.ts";
import { isKeptAsText } from "@kushi/core/sync/kept-text.ts";
import { indexLinks, migrate, VAULT_MIGRATIONS } from "./migrations.ts";
import { sha256Hex } from "../sha256.ts";

/**
 * What a vault operation gives. Plain objects, as outcomes cross the RPC
 * boundary: the error is already the body the API answers with.
 */
export type Outcome<T> =
  | { readonly _tag: "Ok"; readonly value: T }
  | { readonly _tag: "Err"; readonly error: ErrorBody };

/**
 * Where a file's content is: the text of a note or of the task store, kept
 * here (`isKeptAsText`), or, when `text` is null, an attachment in R2 under
 * `hash`. The Worker reads attachments from R2 itself, so they never cross the RPC boundary (ADR 0015).
 */
export type StoredContent = {
  readonly hash: ContentHash;
  readonly text: string | null;
};

/** What storing a file gives: its new version, hash and modification time. */
type StoredWrite = Written & { readonly modifiedAt: number };

/** A file as read: where its content is, and its version. */
export type StoredRead = StoredContent & { readonly version: ServerVersion };

type FileRow = {
  path: string;
  kind: "file" | "directory";
  version: string;
  hash: string | null;
  text: string | null;
  /** When the file was last modified; null for a directory. */
  modified_at: number | null;
};

/**
 * A version in a file's history, and who saved it: the `device` the
 * write came with (see `actorOf`), "" when nobody said.
 */
export type SavedVersion = HistoryVersion & { readonly device: string };

type HistoryRow = {
  seq: number;
  path: string;
  started_at: number;
  saved_at: number;
  device: string;
  hash: string;
  text: string | null;
};

type TrashRow = {
  seq: number;
  path: string;
  deleted_at: number;
  hash: string;
  text: string | null;
};

/**
 * An entry of the activity log as the vault keeps it: who made the change
 * is the actor `actorOf` gave, which the API names (`namedActivity`).
 */
export type LoggedActivity = MergedChange<string>;

/** The SQL condition on `changes` for a change the activity log shows: one with who and when. */
const LOGGED_ACTIVITY = "actor IS NOT NULL AND at IS NOT NULL";
/**
 * The SQL condition on `changes` for a problem, as `isProblem` tells it of
 * the event the change becomes: a conflict copy.
 */
const A_PROBLEM = "json_extract(event, '$.conflictOf') IS NOT NULL";

/**
 * The SQL condition on a row's `path` for a note's, as `isNote` tells it. Not
 * every file with text here is one: the task store has text too, and so does
 * a file that was either before it was renamed.
 */
const A_NOTE = "substr(path, -3) = '.md'";

/** What a `delete` in the change log took away, as it is kept beside the event. */
const deletedKindOf = (stored: unknown): "file" | "folder" =>
  typeof stored === "object" && stored !== null && "kind" in stored && stored.kind === "folder"
    ? "folder"
    : "file";

/** A path as the database holds it: only ever one a request brought in, parsed. */
const storedPath = (raw: string): NotePath => {
  const parsed = parseNotePath(raw);
  return parsed._tag === "Ok"
    ? parsed.value
    : panic("The vault holds something that is not a note path.");
};

// The messages of defects end up in Workers Logs, so none here holds a path or content.

/** How many paths one page of a batch read (`readNotes`) covers. */
export const READ_PAGE = 50;

const done = <T>(value: T): Outcome<T> => ({ _tag: "Ok", value });
const refused = (error: ErrorBody["error"], extra: Partial<ErrorBody> = {}): Outcome<never> => ({
  _tag: "Err",
  error: { error, ...extra },
});

/** How long what an append with an Idempotency-Key answered is kept: 30 days. */
const APPEND_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

/** What an append answered, as kept for its Idempotency-Key. */
const appendResultOf = (stored: string): AppendResult => {
  const value: unknown = JSON.parse(stored);
  return typeof value === "object" &&
    value !== null &&
    "version" in value &&
    typeof value.version === "string" &&
    "hash" in value &&
    typeof value.hash === "string" &&
    "created" in value &&
    typeof value.created === "boolean" &&
    "headingAdded" in value &&
    typeof value.headingAdded === "boolean"
    ? {
        version: value.version,
        hash: value.hash,
        created: value.created,
        headingAdded: value.headingAdded,
      }
    : panic("A kept append result is broken.");
};

/** How long a ticket for a live connection can be used. */
const TICKET_LIFETIME_MS = 60_000;
/** Where the tickets are kept in the object's key-value storage, by ticket. */
const TICKET_PREFIX = "live-ticket:";

/** A ticket as stored: until when it opens a connection, and for which grant. */
type Ticket = { readonly expires: number; readonly grant: string };

const ticketOf = (stored: unknown): Ticket | undefined =>
  typeof stored === "object" &&
  stored !== null &&
  "expires" in stored &&
  typeof stored.expires === "number" &&
  "grant" in stored &&
  typeof stored.grant === "string"
    ? { expires: stored.expires, grant: stored.grant }
    : undefined;

/** The tag a live connection is accepted with: the grant whose ticket opened it. */
const grantTag = (grant: string): string => `grant:${grant}`;

/** The WebSocket close code for a connection whose grant ended. */
const POLICY_VIOLATION = 1008;

/** What a live connection keeps across hibernation: how far it has been given the log. */
type LiveAttachment = { readonly cursor: string };

/** The cursor a live connection's attachment holds; undefined when it holds none. */
const cursorOf = (attachment: unknown): string | undefined =>
  typeof attachment === "object" &&
  attachment !== null &&
  "cursor" in attachment &&
  typeof attachment.cursor === "string"
    ? attachment.cursor
    : undefined;

const randomTicket = (): string =>
  [...crypto.getRandomValues(new Uint8Array(32))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/**
 * One vault: its file list, the notes' text, and the change log, in the
 * object's SQLite. Notes (`.md` in UTF-8) and the task store keep their text
 * here, of which only the notes' is indexed for search and links; every other
 * file is an attachment in R2 under its SHA-256, so the same content is
 * stored once. The API's Worker reads and writes attachments in R2 itself
 * (ADR 0015); this object only records their hashes. Live connections are WebSockets the object accepts with
 * hibernation; each new change is pushed to them.
 */
export class VaultObject extends DurableObject {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    // Nothing reaches the object before its schema is current. If a
    // migration throws, the object resets and the next request tries again.
    void ctx.blockConcurrencyWhile(async () => migrate(ctx.storage, VAULT_MIGRATIONS));
  }

  private get sql(): SqlStorage {
    return this.ctx.storage.sql;
  }

  /** The vault's key for path tokens (路徑代號): always the same one. */
  pathKey(): PathKey {
    const { key } = this.sql.exec<{ key: string }>("SELECT key FROM path_key").one();
    return parsePathKey(key) ?? panic("The vault's key for path tokens is broken.");
  }

  private row(path: string): FileRow | undefined {
    return this.sql.exec<FileRow>("SELECT * FROM files WHERE path = ?", path).toArray()[0];
  }

  private cursor(): string {
    const row = this.sql.exec<{ seq: number | null }>("SELECT MAX(seq) AS seq FROM changes").one();
    return String(row.seq ?? 0);
  }

  /**
   * Logs `event`, made by `actor` (`actorOf`; "" when nobody said, and the
   * activity log leaves it out), now. `deleted` says what a `delete` took
   * away; it is kept in the event's JSON, where a client reading the change
   * log does not see it.
   */
  private log(event: ChangeEvent, actor: string, deleted?: "file" | "folder"): void {
    const stored = deleted === undefined ? event : { ...event, kind: deleted };
    this.sql.exec(
      "INSERT INTO changes (event, actor, at) VALUES (?, ?, ?)",
      JSON.stringify(stored),
      actor === "" ? null : actor,
      Date.now(),
    );
    this.pushSoon();
  }

  private pushScheduled = false;

  /**
   * Pushes the new changes once the transaction that logged them is done.
   * What is pushed is read back from the log, so a change rolled back is
   * never pushed.
   */
  private pushSoon(): void {
    if (this.pushScheduled) return;
    this.pushScheduled = true;
    queueMicrotask(() => {
      this.pushScheduled = false;
      this.push();
    });
  }

  /** Gives each live connection the changes it has not had yet. */
  private push(): void {
    const after = new Map<string, Changes | undefined>();
    for (const socket of this.ctx.getWebSockets()) {
      const cursor = cursorOf(socket.deserializeAttachment());
      if (cursor === undefined) continue;
      if (!after.has(cursor)) after.set(cursor, this.changesSince(cursor));
      const changes = after.get(cursor);
      if (changes === undefined || changes.changes.length === 0) continue;
      // A socket closing already fails to send: its client connects again and catches up.
      const sent = tryCatch(
        () => socket.send(JSON.stringify(changes)),
        () => undefined,
      );
      if (sent._tag === "Ok") {
        socket.serializeAttachment({ cursor: changes.cursor } satisfies LiveAttachment);
      }
    }
  }

  /** A ticket for one live connection of the grant `grant`, good for a minute. */
  async issueTicket(grant: string): Promise<string> {
    const now = Date.now();
    const tickets = await this.ctx.storage.list({ prefix: TICKET_PREFIX });
    const expired = [...tickets]
      .filter(([, stored]) => (ticketOf(stored)?.expires ?? 0) <= now)
      .map(([key]) => key);
    if (expired.length > 0) await this.ctx.storage.delete(expired);
    const ticket = randomTicket();
    const stored: Ticket = { expires: now + TICKET_LIFETIME_MS, grant };
    await this.ctx.storage.put(`${TICKET_PREFIX}${ticket}`, stored);
    return ticket;
  }

  /**
   * Ends what a revoked grant has here: its live connections close and its
   * tickets no longer open one.
   */
  async endGrant(grant: string): Promise<void> {
    const tickets = await this.ctx.storage.list({ prefix: TICKET_PREFIX });
    const its = [...tickets].filter(([, stored]) => ticketOf(stored)?.grant === grant);
    if (its.length > 0) await this.ctx.storage.delete(its.map(([key]) => key));
    for (const socket of this.ctx.getWebSockets(grantTag(grant))) {
      // A socket closed already throws, and there is nothing left to do.
      tryCatch(
        () => socket.close(POLICY_VIOLATION, "The grant was revoked."),
        () => undefined,
      );
    }
  }

  /**
   * Opens a live connection: a WebSocket, let in by a ticket this vault gave
   * and not used yet. It first gets the changes after the cursor it asked
   * from, then each new one.
   */
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const key = `${TICKET_PREFIX}${url.searchParams.get("ticket") ?? ""}`;
    const ticket = ticketOf(await this.ctx.storage.get(key));
    if (ticket === undefined) return new Response("No such ticket.", { status: 403 });
    await this.ctx.storage.delete(key);
    if (ticket.expires <= Date.now()) {
      return new Response("The ticket has expired.", { status: 403 });
    }
    // From here on nothing waits, so no change slips in between the catching up and the pushing.
    const changes = this.changesSince(url.searchParams.get("cursor") ?? "");
    if (changes === undefined) {
      return new Response("This vault never gave that cursor.", { status: 400 });
    }
    const [client, server] = Object.values(new WebSocketPair());
    if (client === undefined || server === undefined) return panic("A WebSocketPair has two ends.");
    this.ctx.acceptWebSocket(server, [grantTag(ticket.grant)]);
    server.serializeAttachment({ cursor: changes.cursor } satisfies LiveAttachment);
    if (changes.changes.length > 0) server.send(JSON.stringify(changes));
    return new Response(null, { status: 101, webSocket: client });
  }

  /** A client says nothing on a live connection; whatever it sends is ignored. */
  override webSocketMessage(): void {}

  override webSocketClose(socket: WebSocket, code: number, reason: string): void {
    // Closing in turn; a socket closed already throws, and there is nothing left to do.
    tryCatch(
      () => socket.close(code, reason),
      () => undefined,
    );
  }

  /**
   * Gets the content ready to store, before any check: text kept here, or an
   * attachment put into R2 (content addressed, so putting it twice is the
   * same object). The check and the write that follow run without a gap.
   * Only for content small enough to cross the RPC boundary: the API stores
   * attachments in R2 itself and records them with `createAttachment`.
   */
  private async prepare(path: NotePath, content: Uint8Array<ArrayBuffer>): Promise<StoredContent> {
    const hash = await sha256Hex(content);
    if (isKeptAsText(path, content, this.env.TEST_SIZE_LIMITS ?? SIZE_LIMITS)) {
      const text = decodeUtf8(content);
      if (text._tag === "Ok") return { hash, text: text.value };
    }
    const bucket = this.env.ATTACHMENTS;
    if ((await bucket.head(hash)) === null) await bucket.put(hash, content);
    return { hash, text: null };
  }

  /**
   * The folders above `path` that are missing, when nothing is at `path` and
   * no file stands where one of those folders should be.
   */
  private placeFor(path: NotePath): Outcome<NotePath[]> {
    if (this.row(path) !== undefined) return refused("already_exists");
    const above = foldersAbove(path);
    const rows = above.map((folder) => this.row(folder));
    if (rows.some((row) => row?.kind === "file")) return refused("not_found");
    return done(above.filter((_, index) => rows[index] === undefined));
  }

  private addFolders(missing: readonly NotePath[], actor: string): void {
    for (const path of missing) {
      this.sql.exec(
        "INSERT INTO files (path, kind, version, hash, text) VALUES (?, 'directory', '', NULL, NULL)",
        path,
      );
      this.log({ type: "create", entry: { kind: "folder", path } }, actor);
    }
  }

  /**
   * Stores the content at `path` as written by `device`, and keeps it in the
   * file's history (see `startsNewVersion`); `fresh` starts a new history
   * version whatever the rule says. `modifiedAt` is now, unless the write is
   * the server's own and keeps the time the file had.
   */
  private storeFile(
    path: NotePath,
    hash: ContentHash,
    text: string | null,
    device: string,
    fresh = false,
    modifiedAt = Date.now(),
  ): StoredWrite {
    const version = crypto.randomUUID();
    const over = this.sql
      .exec<{ hash: string | null }>("SELECT hash FROM files WHERE path = ?", path)
      .toArray()[0]?.hash;
    this.sql.exec(
      "INSERT OR REPLACE INTO files (path, kind, version, hash, text, modified_at) VALUES (?, 'file', ?, ?, ?, ?)",
      path,
      version,
      hash,
      text,
      modifiedAt,
    );
    indexLinks(this.sql, path, isNote(path) ? (text ?? "") : "");
    this.remember(path, over ?? undefined, hash, text, device, fresh);
    return { version, hash, modifiedAt };
  }

  private remember(
    path: NotePath,
    over: ContentHash | undefined,
    hash: ContentHash,
    text: string | null,
    device: string,
    fresh: boolean,
  ): void {
    const now = Date.now();
    const newest = this.sql
      .exec<HistoryRow>("SELECT * FROM history WHERE path = ? ORDER BY seq DESC LIMIT 1", path)
      .toArray()[0];
    if (
      fresh ||
      newest === undefined ||
      startsNewVersion(
        path,
        { startedAt: newest.started_at, device: newest.device, hash: newest.hash },
        over,
        device,
        now,
      )
    ) {
      this.sql.exec(
        "INSERT INTO history (path, started_at, saved_at, device, hash, text) VALUES (?, ?, ?, ?, ?, ?)",
        path,
        now,
        now,
        device,
        hash,
        text,
      );
      // `purge` runs when someone looks at the past. The task store gets a
      // version a day whether or not anyone does, so it forgets here too.
      if (path === taskStorePath) {
        this.sql.exec("DELETE FROM history WHERE path = ? AND saved_at < ?", path, keptSince(now));
      }
    } else {
      this.sql.exec(
        "UPDATE history SET saved_at = ?, device = ?, hash = ?, text = ? WHERE seq = ?",
        now,
        device,
        hash,
        text,
        newest.seq,
      );
    }
  }

  /**
   * Forgets what is kept no longer: files in the trash for 30 days, the
   * versions of an attachment or of the task store saved 30 days ago, except
   * the newest, and the changes and reports logged 90 days ago. A note's
   * versions stay for good, also once it is renamed to something else.
   * Attachments themselves stay in R2, which every vault shares by content.
   */
  private purge(): void {
    this.forgetOldChanges();
    const since = keptSince(Date.now());
    this.sql.exec("DELETE FROM trash WHERE deleted_at < ?", since);
    this.sql.exec(
      `DELETE FROM history WHERE (text IS NULL OR path = ?) AND saved_at < ?
       AND seq NOT IN (SELECT MAX(seq) FROM history GROUP BY path)`,
      taskStorePath,
      since,
    );
  }

  /** The version `id` of the file at `path`, when there is such a file and version. */
  private versionRow(path: NotePath, id: string): HistoryRow | undefined {
    if (this.row(path)?.kind !== "file" || !/^\d+$/.test(id)) return undefined;
    return this.sql
      .exec<HistoryRow>("SELECT * FROM history WHERE seq = ? AND path = ?", Number(id), path)
      .toArray()[0];
  }

  /** Every file's path. */
  private filePaths(): NotePath[] {
    return this.sql
      .exec<{ path: string }>("SELECT path FROM files WHERE kind = 'file'")
      .toArray()
      .map((row) => storedPath(row.path));
  }

  /**
   * The notes whose links `plan` may change, at their paths before it:
   * those that move, and those the link index has a link of named as a
   * file that moves. Notes not in UTF-8 have no text here and are left out.
   */
  private notesToCheck(plan: MovePlan): NoteToCheck[] {
    const names = [...namesAMoveChanges(plan)];
    const paths = new Set<string>(notesMovedBy(plan));
    // A query binds at most 100 values.
    for (let start = 0; start < names.length; start += 90) {
      const some = names.slice(start, start + 90);
      const rows = this.sql
        .exec<{ source: string }>(
          `SELECT DISTINCT source FROM links WHERE name IN (${some.map(() => "?").join(", ")})`,
          ...some,
        )
        .toArray();
      for (const row of rows) paths.add(row.source);
    }
    return [...paths].flatMap((path) => {
      const text = this.row(path)?.text;
      return text === null || text === undefined ? [] : [{ path: storedPath(path), text }];
    });
  }

  /** Renames everything at or inside `from` to sit at or inside `to`: one range, no LIKE. */
  private moveRows(from: NotePath, to: NotePath): void {
    // Everything inside sorts between "<from>/" and "<from>0" ('0' follows '/').
    for (const [table, column] of [
      ["files", "path"],
      ["links", "source"],
      ["history", "path"],
    ] as const) {
      this.sql.exec(
        `UPDATE ${table} SET ${column} = ? || substr(${column}, length(?) + 1)
         WHERE ${column} = ? OR (${column} > ? AND ${column} < ?)`,
        to,
        from,
        from,
        `${from}/`,
        `${from}0`,
      );
    }
  }

  list(): Listing {
    const entries = this.sql
      .exec<FileRow>("SELECT path, kind, version, hash, modified_at FROM files ORDER BY path")
      .toArray()
      .map((row): ListEntry =>
        row.kind === "directory"
          ? { kind: "folder", path: storedPath(row.path) }
          : {
              kind: "file",
              path: storedPath(row.path),
              version: row.version,
              hash: row.hash ?? "",
              ...(row.modified_at === null ? {} : { modifiedAt: row.modified_at }),
            },
      );
    return { entries, cursor: this.cursor() };
  }

  /**
   * Forgets the changes made 90 days ago (`CHANGES_KEPT_MS`), and those
   * logged before changes had a time. The newest change stays whatever its
   * age: the cursor counts to it, and a client that saw it still follows on.
   * Changes are logged in time order, so the ones forgotten are the oldest.
   * The reports made 90 days ago go too. `purge` runs it, and so does each
   * read of the logs, which a vault no one writes to would not purge.
   */
  private forgetOldChanges(): void {
    const keptFrom = changesKeptSince(Date.now());
    this.sql.exec(
      `DELETE FROM changes WHERE seq < COALESCE(
         (SELECT MIN(seq) FROM changes WHERE at >= ?),
         (SELECT MAX(seq) FROM changes))`,
      keptFrom,
    );
    this.sql.exec("DELETE FROM reports WHERE at < ?", keptFrom);
  }

  /**
   * The changes after `cursor`; undefined when this vault never gave that
   * cursor, or the changes after it are forgotten.
   */
  changesSince(cursor: string): Changes | undefined {
    this.forgetOldChanges();
    const seen = Number(cursor);
    const last = Number(this.cursor());
    const oldest = this.sql
      .exec<{ seq: number | null }>("SELECT MIN(seq) AS seq FROM changes")
      .one().seq;
    if (!/^\d+$/.test(cursor) || seen > last || seen < (oldest ?? 1) - 1) return undefined;
    const changes = this.sql
      .exec<{ seq: number; event: string }>(
        "SELECT seq, event FROM changes WHERE seq > ? ORDER BY seq",
        seen,
      )
      .toArray()
      .map(
        (row): ChangeEvent =>
          parseChangeEvent(JSON.parse(row.event)) ??
          panic(`The logged change ${row.seq} is broken.`),
      );
    return { changes, cursor: String(last) };
  }

  /**
   * The notes holding `query`, ignoring case. Three characters or more go
   * through the trigram index; shorter ones (a two-character Chinese word)
   * scan every note's text with `lower` and `instr`, as LIKE caps its
   * pattern at 50 bytes. Either way `searchNotes` confirms each candidate
   * and cuts the snippets.
   */
  search(query: string): SearchHit[] {
    if (query === "") return [];
    const candidates =
      characterCount(query) >= TRIGRAM_LENGTH
        ? this.sql
            .exec<{ path: string; text: string }>(
              "SELECT path, text FROM note_search WHERE note_search MATCH ?",
              `"${query.replaceAll('"', '""')}"`,
            )
            .toArray()
        : // SQLite's lower() folds ASCII only: a short query scans every note
          // and `searchNotes` folds case as JavaScript does.
          this.sql
            .exec<{ path: string; text: string }>(
              `SELECT path, text FROM files WHERE text IS NOT NULL AND ${A_NOTE}`,
            )
            .toArray();
    return searchNotes(
      candidates.map((row) => ({ path: storedPath(row.path), text: row.text })),
      query,
    );
  }

  /** Where the content of the file at `path` is, and its version. */
  read(path: NotePath): Outcome<StoredRead> {
    const row = this.row(path);
    if (row?.kind !== "file" || row.hash === null) return refused("not_found");
    return done({ version: row.version, hash: row.hash, text: row.text });
  }

  /** The history of the file at `path`, newest first, with who saved each version. */
  history(path: NotePath): Outcome<SavedVersion[]> {
    if (this.row(path)?.kind !== "file") return refused("not_found");
    this.purge();
    const versions = this.sql
      .exec<HistoryRow>(
        "SELECT seq, saved_at, hash, device FROM history WHERE path = ? ORDER BY seq DESC",
        path,
      )
      .toArray()
      .map((row) => ({
        id: String(row.seq),
        savedAt: row.saved_at,
        hash: row.hash,
        device: row.device,
      }));
    return done(versions);
  }

  /** Where the content of the version `id` of the file at `path` is. */
  readVersion(path: NotePath, id: string): Outcome<StoredContent> {
    this.purge();
    const row = this.versionRow(path, id);
    if (row === undefined) return refused("not_found");
    return done({ hash: row.hash, text: row.text });
  }

  /** Puts the version `id` back as the content of the file at `path`, if it is still at `expected`. */
  restoreVersion(
    path: NotePath,
    id: string,
    expected: ServerVersion,
    device = "",
  ): Outcome<Written> {
    return this.ctx.storage.transactionSync(() => {
      this.purge();
      const restored = this.versionRow(path, id);
      const row = this.row(path);
      if (restored === undefined || row === undefined) return refused("not_found");
      if (row.version !== expected) return refused("version_conflict", { current: row.version });
      const written = this.storeFile(path, restored.hash, restored.text, device, true);
      this.log({ type: "write", path, ...written, reason: "edit" }, device);
      return done(written);
    });
  }

  /** The files in the trash, the most recently deleted first. */
  trash(): TrashedFile[] {
    this.purge();
    return this.sql
      .exec<TrashRow>("SELECT seq, path, deleted_at, hash FROM trash ORDER BY seq DESC")
      .toArray()
      .map((row) => ({
        id: String(row.seq),
        path: storedPath(row.path),
        deletedAt: row.deleted_at,
        hash: row.hash,
      }));
  }

  /** Puts the file `id` back from the trash where it was. */
  restoreTrashed(id: string, device = ""): Outcome<Untrashed> {
    return this.ctx.storage.transactionSync(() => {
      this.purge();
      const trashed = /^\d+$/.test(id)
        ? this.sql.exec<TrashRow>("SELECT * FROM trash WHERE seq = ?", Number(id)).toArray()[0]
        : undefined;
      if (trashed === undefined) return refused("not_in_trash");
      const path = storedPath(trashed.path);
      const place = this.placeFor(path);
      if (place._tag === "Err") return refused(place.error.error, { path });
      this.addFolders(place.value, device);
      this.sql.exec("DELETE FROM trash WHERE seq = ?", trashed.seq);
      const written = this.storeFile(path, trashed.hash, trashed.text, device, true);
      this.log({ type: "create", entry: { kind: "file", path, ...written } }, device);
      return done({ path, ...written });
    });
  }

  /**
   * The notes among `paths` with their text, read in one query: a page of a
   * batch read, which the API streams page by page. Keep `paths` within
   * READ_PAGE, as SQLite binds at most 100 values a statement here.
   */
  readNotes(paths: readonly NotePath[]): ReadNote[] {
    if (paths.length === 0) return [];
    if (paths.length > READ_PAGE) return panic(`A page of a batch read holds ${READ_PAGE} paths.`);
    return this.sql
      .exec<FileRow>(
        `SELECT path, version, hash, text FROM files
         WHERE kind = 'file' AND text IS NOT NULL AND ${A_NOTE} AND path IN (${paths.map(() => "?").join(", ")})`,
        ...paths,
      )
      .toArray()
      .map((row) => ({
        path: storedPath(row.path),
        text: row.text ?? "",
        version: row.version,
        hash: row.hash ?? "",
      }));
  }

  async write(
    path: NotePath,
    content: Uint8Array<ArrayBuffer>,
    expected: ServerVersion,
    device = "",
  ): Promise<Outcome<Written>> {
    return this.writeStored(path, await this.prepare(path, content), expected, device);
  }

  /**
   * Writes the attachment already in R2 under `hash` as the content of the
   * file at `path`, if it is still at `expected`.
   */
  writeAttachment(
    path: NotePath,
    hash: ContentHash,
    expected: ServerVersion,
    device = "",
  ): Outcome<Written> {
    return this.writeStored(path, { hash, text: null }, expected, device);
  }

  private writeStored(
    path: NotePath,
    { hash, text }: StoredContent,
    expected: ServerVersion,
    device: string,
  ): Outcome<Written> {
    return this.ctx.storage.transactionSync(() => {
      const row = this.row(path);
      if (row?.kind !== "file") return refused("not_found");
      if (row.version !== expected) return refused("version_conflict", { current: row.version });
      const written = this.storeFile(path, hash, text, device);
      this.log({ type: "write", path, ...written, reason: "edit" }, device);
      return done(written);
    });
  }

  /** Creates a file at `path`; with `conflictOf`, a conflict copy (衝突副本) of that file. */
  async create(
    path: NotePath,
    content: Uint8Array<ArrayBuffer>,
    device = "",
    conflictOf?: NotePath,
  ): Promise<Outcome<Written>> {
    return this.createStored(path, await this.prepare(path, content), device, conflictOf);
  }

  /** Creates a file at `path` holding the attachment already in R2 under `hash`, as `create`. */
  createAttachment(
    path: NotePath,
    hash: ContentHash,
    device = "",
    conflictOf?: NotePath,
  ): Outcome<Written> {
    return this.createStored(path, { hash, text: null }, device, conflictOf);
  }

  private createStored(
    path: NotePath,
    { hash, text }: StoredContent,
    device: string,
    conflictOf: NotePath | undefined,
  ) {
    return this.ctx.storage.transactionSync((): Outcome<Written> => {
      const place = this.placeFor(path);
      if (place._tag === "Err") return place;
      this.addFolders(place.value, device);
      const written = this.storeFile(path, hash, text, device, true);
      const entry = { kind: "file" as const, path, ...written };
      this.log(
        conflictOf === undefined
          ? { type: "create", entry }
          : { type: "create", entry, conflictOf },
        device,
      );
      return done(written);
    });
  }

  /**
   * Appends (追加) `text` to the end of the section `heading` opens in the
   * note at `path` (`appendToSection`), creating the note, and the folders
   * above it, when there is none; all in one transaction, so no other write
   * comes in between. `actor` is who appends (`actorOf`): with an
   * `idempotencyKey`, an append that actor already made with that key
   * in the last 30 days is answered as it was, and nothing is appended.
   * Something other than a note with text at `path` (a folder, a note not
   * in UTF-8) is already_exists.
   */
  append(
    path: NotePath,
    heading: Heading | undefined,
    text: string,
    actor: string,
    idempotencyKey?: string,
  ): Outcome<AppendResult> {
    return this.ctx.storage.transactionSync(() => {
      const now = Date.now();
      this.sql.exec("DELETE FROM appends WHERE appended_at < ?", now - APPEND_KEPT_MS);
      if (idempotencyKey !== undefined) {
        const kept = this.sql
          .exec<{ result: string }>(
            "SELECT result FROM appends WHERE credential = ? AND key = ?",
            actor,
            idempotencyKey,
          )
          .toArray()[0];
        if (kept !== undefined) return done(appendResultOf(kept.result));
      }
      const row = this.row(path);
      if (row !== undefined && (row.kind !== "file" || row.text === null)) {
        return refused("already_exists");
      }
      const place = row === undefined ? this.placeFor(path) : done([]);
      if (place._tag === "Err") return place;
      const appended = appendToSection(row?.text ?? undefined, heading, text);
      const hash = sha256HexNow(encodeUtf8(appended.text));
      this.addFolders(place.value, actor);
      const written = this.storeFile(path, hash, appended.text, actor, appended.created);
      this.log(
        appended.created
          ? { type: "create", entry: { kind: "file", path, ...written } }
          : { type: "write", path, ...written, reason: "edit" },
        actor,
      );
      const result: AppendResult = {
        version: written.version,
        hash,
        created: appended.created,
        headingAdded: appended.headingAdded,
      };
      if (idempotencyKey !== undefined) {
        this.sql.exec(
          "INSERT INTO appends (credential, key, appended_at, result) VALUES (?, ?, ?, ?)",
          actor,
          idempotencyKey,
          now,
          JSON.stringify(result),
        );
      }
      return done(result);
    });
  }

  createFolder(path: NotePath, actor = ""): Outcome<null> {
    return this.ctx.storage.transactionSync(() => {
      const place = this.placeFor(path);
      if (place._tag === "Err") return place;
      this.addFolders([...place.value, path], actor);
      return done(null);
    });
  }

  /** Deletes the file at `path`, if it is still at `expected`, into the trash. */
  deleteFile(path: NotePath, expected: ServerVersion, actor = ""): Outcome<null> {
    return this.ctx.storage.transactionSync(() => {
      const row = this.row(path);
      if (row?.kind !== "file" || row.hash === null) return refused("not_found");
      if (row.version !== expected) return refused("version_conflict", { current: row.version });
      this.purge();
      this.sql.exec(
        "INSERT INTO trash (path, deleted_at, hash, text) VALUES (?, ?, ?, ?)",
        path,
        Date.now(),
        row.hash,
        row.text,
      );
      this.sql.exec("DELETE FROM files WHERE path = ?", path);
      this.sql.exec("DELETE FROM links WHERE source = ?", path);
      this.log({ type: "delete", path }, actor, "file");
      return done(null);
    });
  }

  /**
   * Moves the file or folder at `from` to `to`, and with `links: "rewrite"`
   * rewrites the links the move changes, all in one transaction. Also says
   * which of the two it moved.
   */
  move(
    from: NotePath,
    to: NotePath,
    options: MoveOptions,
    device = "",
  ): Outcome<Moved & { readonly kind: "file" | "folder" }> {
    return this.ctx.storage.transactionSync(() => {
      const row = this.row(from);
      if (row === undefined) return refused("not_found", { path: from });
      if (options.expected !== undefined) {
        if (row.kind !== "file") return refused("not_found", { path: from });
        if (row.version !== options.expected) {
          return refused("version_conflict", { current: row.version, path: from });
        }
      }
      const place = this.placeFor(to);
      if (place._tag === "Err") return refused(place.error.error, { path: to });
      const plan = planServerMove(this.filePaths(), from, to);
      const rewrites =
        options.links === "rewrite" ? rewriteLinks(plan, this.notesToCheck(plan)) : [];
      this.addFolders(place.value, device);
      this.moveRows(from, to);
      // Renamed to a note, or from one: only a note's links are in the index.
      if (row.kind === "file" && isNote(from) !== isNote(to)) {
        indexLinks(this.sql, to, isNote(to) ? (row.text ?? "") : "");
      }
      this.log({ type: row.kind === "file" ? "moveFile" : "moveFolder", from, to }, device);
      const rewritten = rewrites.map((rewrite): RewrittenNote => {
        const path = plan.moves.get(rewrite.path) ?? rewrite.path;
        const hash = sha256HexNow(encodeUtf8(rewrite.text));
        const kept = this.row(path)?.modified_at ?? undefined;
        const written = this.storeFile(path, hash, rewrite.text, device, false, kept);
        this.log({ type: "write", path, ...written, reason: "renameLinks" }, device);
        return { path, version: written.version, hash };
      });
      return done({ rewritten, kind: row.kind === "file" ? "file" : "folder" });
    });
  }

  deleteFolder(path: NotePath, actor = ""): Outcome<null> {
    return this.ctx.storage.transactionSync(() => {
      const row = this.row(path);
      if (row?.kind !== "directory") return refused("not_found");
      // Everything inside sorts between "<path>/" and "<path>0" ('0' follows '/').
      const inside = this.sql
        .exec("SELECT 1 FROM files WHERE path > ? AND path < ? LIMIT 1", `${path}/`, `${path}0`)
        .toArray();
      if (inside.length > 0) return refused("folder_not_empty");
      this.sql.exec("DELETE FROM files WHERE path = ?", path);
      this.log({ type: "delete", path }, actor, "folder");
      return done(null);
    });
  }

  /**
   * Logs `reports` (回報) sent by `actor`, as `ServerVault.report` tells:
   * once each by ID, at their time or now when that is later, none older
   * than the activity log keeps.
   */
  report(reports: readonly Report[], actor: string): void {
    const now = Date.now();
    const since = changesKeptSince(now);
    for (const { id, at, event } of reports) {
      if (at < since) continue;
      this.sql.exec(
        `INSERT INTO reports (id, actor, at, event, problem) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO NOTHING`,
        id,
        actor,
        Math.min(at, now),
        JSON.stringify(event),
        isProblem(event) ? 1 : 0,
      );
    }
  }

  /**
   * A page of the activity log (活動紀錄), newest first: up to `limit` of
   * the changes logged, with who made them and when, and the reports sent,
   * before the entry `before` (from the newest when undefined), and whether
   * older ones remain. Changes logged before the vault kept who and when are
   * left out. With `problems`, only the problems (`isProblem`); either way,
   * how many problems the whole log holds.
   */
  activity(
    before: string | undefined,
    limit: number,
    problems = false,
  ): { entries: LoggedActivity[]; more: boolean; problems: number } {
    this.forgetOldChanges();
    // The newest change outlives the 90 days (see `forgetOldChanges`), but not here.
    const keptFrom = changesKeptSince(Date.now());
    const counted =
      this.sql
        .exec<{ count: number }>(
          `SELECT COUNT(*) AS count FROM changes WHERE ${LOGGED_ACTIVITY} AND at >= ? AND ${A_PROBLEM}`,
          keptFrom,
        )
        .one().count +
      this.sql
        .exec<{ count: number }>("SELECT COUNT(*) AS count FROM reports WHERE problem = 1")
        .one().count;
    const place =
      before === undefined
        ? { at: Number.MAX_SAFE_INTEGER, log: "report" as const, seq: Number.MAX_SAFE_INTEGER }
        : activityPlace(before);
    if (place === undefined) return { entries: [], more: false, problems: counted };
    // Changes are logged in time order, so before a change is before its
    // place in the log; before a report, at or before its time.
    const [changesBefore, changeBound] =
      place.log === "change" ? ["seq < ?", place.seq] : ["at <= ?", place.at];
    // The cursors read rows as they are asked for, so merging stops reading
    // once it has the page.
    const changeRows = this.sql.exec<{ seq: number; event: string; actor: string; at: number }>(
      `SELECT seq, event, actor, at FROM changes
       WHERE ${changesBefore} AND ${LOGGED_ACTIVITY} AND at >= ? ${problems ? `AND ${A_PROBLEM}` : ""}
       ORDER BY seq DESC`,
      changeBound,
      keptFrom,
    );
    const reportRows = this.sql.exec<{ seq: number; event: string; actor: string; at: number }>(
      `SELECT seq, event, actor, at FROM reports
       WHERE (at < ? OR (at = ? AND seq < ?)) ${problems ? "AND problem = 1" : ""}
       ORDER BY at DESC, seq DESC`,
      place.at,
      place.at,
      // At the same time, a report reads before a change, and after a later report.
      place.log === "report" ? place.seq : 0,
    );
    // What is logged at or after `before`, which may hold saves an entry read before has.
    const newerRows =
      before === undefined || problems
        ? []
        : this.sql.exec<{ seq: number; event: string; actor: string; at: number }>(
            `SELECT seq, event, actor, at FROM changes
             WHERE ${place.log === "change" ? "seq >= ?" : "at > ?"} AND at < ?
               AND ${LOGGED_ACTIVITY} AND at >= ?
             ORDER BY seq DESC`,
            place.log === "change" ? place.seq : place.at,
            place.at + HISTORY_STEP_MS,
            keptFrom,
          );
    const loggedChanges = function* (
      rows: Iterable<{ seq: number; event: string; actor: string; at: number }>,
    ): Generator<LoggedChange<string>> {
      for (const row of rows) {
        const stored: unknown = JSON.parse(row.event);
        const event = parseChangeEvent(stored) ?? panic(`The logged change ${row.seq} is broken.`);
        yield {
          id: activityId({ at: row.at, log: "change", seq: row.seq }),
          at: row.at,
          actor: row.actor,
          event: activityEventOf(event, deletedKindOf(stored)),
        };
      }
    };
    const reports = function* (): Generator<LoggedChange<string>> {
      for (const row of reportRows) {
        const id = activityId({ at: row.at, log: "report", seq: row.seq });
        const event: unknown = JSON.parse(row.event);
        const report =
          parseReport({ id, at: row.at, event }) ??
          panic(`The logged report ${row.seq} is broken.`);
        yield { id, at: row.at, actor: row.actor, event: report.event };
      }
    };
    return {
      ...mergedActivity(
        newestFirst(loggedChanges(changeRows), reports()),
        limit,
        (one, other) => one === other,
        loggedChanges(newerRows),
      ),
      problems: counted,
    };
  }
}
