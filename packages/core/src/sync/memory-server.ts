import { err, gen, match, ok, panic, type Result } from "../lib/result/index.ts";
import { sha256Hex } from "../lib/sha256/index.ts";
import { decodeUtf8, encodeUtf8 } from "../lib/utf8/index.ts";
import {
  AlreadyExists,
  FileNotFound,
  FolderNotEmpty,
  foldersAbove,
  isNote,
  isWithin,
  movedAlong,
  type NotePath,
  parseNotePath,
} from "../core/vault/index.ts";
import {
  linkNamesIn,
  type MovePlan,
  type NoteToCheck,
  rewriteLinks,
} from "../editor/core/index.ts";
import {
  type ActivityActor,
  type ActivityEntry,
  type ActivityEvent,
  activityLimit,
  API_VERSION,
  type ChangeEvent,
  type ChangeListener,
  type ContentHash,
  CursorExpired,
  Forbidden,
  type HistoryVersion,
  type ListEntry,
  type ReadNote,
  type RewrittenNote,
  type ServerVault,
  type ServerVersion,
  NoThumbnail,
  NotInTrash,
  REPORTS_MAX,
  TooLarge,
  VersionConflict,
} from "./protocol.ts";
import { taskStorePath } from "../core/tasks/task-store-path.ts";
import { isKeptAsText } from "./kept-text.ts";
import { exceededLimit, SIZE_LIMITS, type SizeLimits } from "./limits.ts";
import { changesKeptSince, HISTORY_STEP_MS, keptSince, startsNewVersion } from "./history.ts";
import { namesAMoveChanges, notesMovedBy, planServerMove } from "./server-move.ts";
import { canHaveThumbnail, THUMBNAIL_SIZE } from "./thumbnails.ts";
import { searchNotes } from "./search.ts";
import {
  activityEventOf,
  activityId,
  activityPlace,
  isOlder,
  isProblem,
  mergedActivity,
  newestFirst,
} from "./activity.ts";

/** What a vault on the memory server starts with: files (content by path) and empty folders. */
export type MemoryServerSeed = {
  readonly files: Readonly<Record<string, string | Uint8Array<ArrayBuffer>>>;
  readonly folders?: readonly string[];
};

type StoredFile = {
  readonly content: Uint8Array<ArrayBuffer>;
  readonly version: ServerVersion;
  readonly hash: ContentHash;
  readonly modifiedAt: number;
  /** Whether the real server keeps it as text, not as an attachment. */
  readonly text: boolean;
};

const parsePath = (raw: string): NotePath =>
  match(parseNotePath(raw), {
    Ok: ({ value }) => value,
    Err: () => panic(`"${raw}" is not a path a memory server can hold`),
  });

/** A version in a file's history. */
type StoredVersion = {
  readonly id: string;
  readonly startedAt: number;
  readonly savedAt: number;
  readonly device: string;
  readonly content: Uint8Array<ArrayBuffer>;
  readonly hash: ContentHash;
  /** Whether the real server keeps it as text, not as an attachment. */
  readonly text: boolean;
};

/** A deleted file in the trash. */
type TrashedEntry = {
  readonly id: string;
  readonly path: NotePath;
  readonly deletedAt: number;
  readonly content: Uint8Array<ArrayBuffer>;
  readonly hash: ContentHash;
  readonly text: boolean;
};

/** How a memory server behaves beyond its seed. */
export type MemoryServerOptions = {
  /** The size limits it holds uploads to; tests make them small. Every deployment's by default. */
  readonly limits?: SizeLimits;
  /**
   * The name of the device (裝置) the vault writes as unless opened with
   * `asDevice`, as the activity log shows it; "memory" by default.
   */
  readonly device?: string;
  /**
   * The time now, in milliseconds since the epoch, which the activity log,
   * the trash, the history and the modification times record; `Date.now` by default.
   */
  readonly now?: () => number;
};

/** A vault on the memory server: the sync protocol, and what tests do to the server itself. */
export type MemoryServerVault = ServerVault & {
  /**
   * The same vault, written to by the device named `device`, as its history
   * and activity log tell writes apart.
   */
  readonly asDevice: (device: string) => ServerVault;
  /** The same vault, written to through the integration key named `name`. */
  readonly asIntegrationKey: (name: string) => ServerVault;
  /** Drops every subscription's connection, as a network outage would: each is told it is lost. */
  readonly dropConnections: () => void;
  /** How many subscriptions are in place. */
  readonly subscribers: () => number;
  /**
   * Forgets every cursor it gave, as a vault made anew would: each
   * subscription is dropped, and the old cursors are CursorExpired.
   */
  readonly forgetCursors: () => void;
};

/** Whether two changes were made by the same device or key, as the activity log merges them. */
const sameActor = (one: ActivityActor, other: ActivityActor): boolean =>
  one.kind === other.kind && one.name === other.name;

/**
 * The thumbnail this server gives of the image whose hash is `hash`: a WebP of the
 * right size and one colour, the first three bytes of the hash, so images
 * that differ have thumbnails that do.
 */
const plainThumbnail = (hash: ContentHash): Uint8Array<ArrayBuffer> => {
  // A lossless WebP (VP8L), its bits lowest first. Each prefix code has one
  // symbol, which takes no bits, so the pixels themselves take none.
  const bits: number[] = [];
  const put = (value: number, count: number) => {
    for (let bit = 0; bit < count; bit += 1) bits.push((value >> bit) & 1);
  };
  put(THUMBNAIL_SIZE - 1, 14);
  put(THUMBNAIL_SIZE - 1, 14);
  // No alpha, version 0; no transform, no colour cache, one group of codes.
  put(0, 1 + 3 + 3);
  const colour = (at: number) => Number.parseInt(hash.slice(at * 2, at * 2 + 2), 16);
  for (const symbol of [colour(1), colour(0), colour(2), 255]) {
    // A simple code, of one symbol, of 8 bits.
    put(0b101, 3);
    put(symbol, 8);
  }
  // The distances' code: simple, of one symbol, 0, of 1 bit.
  put(0b0001, 4);
  const data = new Uint8Array(Math.ceil(bits.length / 8));
  bits.forEach((bit, at) => {
    data[at >> 3] = (data[at >> 3] ?? 0) | (bit << (at & 7));
  });

  const ascii = (text: string) => Array.from(text, (letter) => letter.charCodeAt(0));
  const uint32 = (value: number) => [0, 8, 16, 24].map((shift) => (value >> shift) & 0xff);
  const chunk = [0x2f, ...data];
  const padded = chunk.length % 2 === 0 ? chunk : [...chunk, 0];
  return Uint8Array.from([
    ...ascii("RIFF"),
    ...uint32(12 + padded.length),
    ...ascii("WEBPVP8L"),
    ...uint32(chunk.length),
    ...padded,
  ]);
};

/**
 * A vault on a Kushi server, kept in memory: the sync protocol without a
 * network, for the tests of the app and the sync core.
 * Behaves like the real server (see `describeProtocolContract`).
 */

export const createMemoryServerVault = (
  seed: MemoryServerSeed,
  {
    limits = SIZE_LIMITS,
    device: thisDevice = "memory",
    now: clock = Date.now,
  }: MemoryServerOptions = {},
): MemoryServerVault => {
  /** TooLarge when `content` is over its limit at `path`. */
  const withinLimit = (path: NotePath, content: Uint8Array): Result<void, TooLarge> => {
    const limit = exceededLimit(path, content, limits);
    return limit === undefined ? ok(undefined) : err(new TooLarge(path, limit));
  };
  // Versions count up across the vault, so no two versions of a file are alike.
  let lastVersion = 0;
  const files = new Map<NotePath, StoredFile>();
  const folders = new Set<NotePath>();
  /** The change log; a cursor is how many of its events a client has seen. */
  const log: ChangeEvent[] = [];
  /** Each file's history, oldest version first, by path. */
  const history = new Map<NotePath, StoredVersion[]>();
  /** The deleted files, oldest first. */
  let trash: TrashedEntry[] = [];
  let lastId = 0;
  const newId = () => {
    lastId += 1;
    return `h${lastId}`;
  };
  /** Which one a version was, of all the IDs given. */
  const madeAs = ({ id }: StoredVersion): number => Number(id.slice(1));
  /** Counts up each time the cursors given so far are forgotten. */
  let era = 0;
  /** The cursor after the first `seen` events of the log. */
  const cursorAt = (seen: number): string => (era === 0 ? String(seen) : `${era}.${seen}`);
  /** The activity log: each change of `log` with who made it and when, oldest first. */
  const activity: ActivityEntry[] = [];
  /** The reports devices sent (回報), in the order they came, each as an entry of the activity log. */
  let reports: ActivityEntry[] = [];
  /** The IDs of the reports logged, so one sent again is logged once. */
  const reported = new Set<string>();
  let lastReport = 0;
  /** How many of the oldest changes, in `log` and `activity`, are forgotten: see `CHANGES_KEPT_MS`. */
  let forgotten = 0;
  /** Forgets the changes and reports made before what the change log keeps. */
  const forgetOldChanges = () => {
    const since = changesKeptSince(clock());
    while ((activity[forgotten]?.at ?? since) < since) forgotten += 1;
    reports = reports.filter((entry) => entry.at >= since);
  };
  /** Each subscription, and how many events of the log it has been given. */
  const subscribers = new Map<ChangeListener, { seen: number }>();

  /** Gives each subscriber what it has not had yet, later, as a network would. */
  const push = () =>
    void Promise.resolve().then(() => {
      for (const [listener, subscriber] of subscribers) {
        if (subscriber.seen === log.length) continue;
        const changes = log.slice(subscriber.seen);
        subscriber.seen = log.length;
        listener.changes({ changes, cursor: cursorAt(log.length) });
      }
    });

  /**
   * Adds `event`, made by `actor`, to the change log and the activity log,
   * and pushes it; `deleted` says what a `delete` took away.
   */
  const logged = (event: ChangeEvent, actor: ActivityActor, deleted?: "file" | "folder") => {
    log.push(event);
    const told: ActivityEvent = activityEventOf(event, deleted);
    const at = clock();
    const id = activityId({ at, log: "change", seq: activity.length + 1 });
    activity.push({ id, at, actor, event: told });
    push();
  };

  /** The position in the log `cursor` stands for; CursorExpired when this server never gave it. */
  const seenAt = (cursor: string): Result<number, CursorExpired> => {
    forgetOldChanges();
    const prefix = era === 0 ? "" : `${era}.`;
    const seen = Number(cursor.slice(prefix.length));
    return cursor.startsWith(prefix) &&
      cursor.length > prefix.length &&
      Number.isInteger(seen) &&
      seen >= forgotten &&
      seen <= log.length
      ? ok(seen)
      : err(new CursorExpired(cursor));
  };

  /** Keeps `file`, just written at `path` over `over` by `device`, in the history: see `startsNewVersion`. */
  const remember = (
    path: NotePath,
    over: ContentHash | undefined,
    file: StoredFile,
    device: string,
    fresh: boolean,
  ) => {
    const now = clock();
    const versions = history.get(path) ?? [];
    const newest = versions.at(-1);
    const saved = {
      savedAt: now,
      device,
      content: file.content,
      hash: file.hash,
      text: file.text,
    };
    if (fresh || newest === undefined || startsNewVersion(path, newest, over, device, now)) {
      versions.push({ id: newId(), startedAt: now, ...saved });
    } else {
      versions[versions.length - 1] = { ...newest, ...saved };
    }
    history.set(path, versions);
  };

  /**
   * Forgets what is kept no longer: the trash and the old versions of
   * attachments and the task store past 30 days, and the changes and reports past 90.
   */
  const purge = () => {
    forgetOldChanges();
    const since = keptSince(clock());
    trash = trash.filter((entry) => entry.deletedAt >= since);
    for (const [path, versions] of history) {
      history.set(
        path,
        versions.filter(
          (version, index) =>
            index === versions.length - 1 ||
            version.savedAt >= since ||
            (version.text && path !== taskStorePath),
        ),
      );
    }
  };

  /**
   * Stores `content` at `path` as written by `device`; `fresh` starts a new
   * history version whatever the rule says. `modifiedAt` is now, unless the
   * write is the server's own and keeps the time the file had. `text` is
   * what the path and the content make it, unless it was kept before.
   */
  const store = (
    path: NotePath,
    content: Uint8Array<ArrayBuffer>,
    device: string,
    fresh = false,
    modifiedAt = clock(),
    text = isKeptAsText(path, content, limits),
  ): StoredFile => {
    lastVersion += 1;
    // Copied, so a caller changing its array later does not change the file.
    const file = {
      content: content.slice(),
      version: String(lastVersion),
      hash: sha256Hex(content),
      modifiedAt,
      text,
    };
    const over = files.get(path)?.hash;
    files.set(path, file);
    remember(path, over, file, device, fresh);
    return file;
  };

  for (const [raw, content] of Object.entries(seed.files)) {
    const path = parsePath(raw);
    for (const folder of foldersAbove(path)) folders.add(folder);
    store(path, typeof content === "string" ? encodeUtf8(content) : content, "seed", true);
  }
  for (const raw of seed.folders ?? []) {
    const path = parsePath(raw);
    for (const folder of [...foldersAbove(path), path]) folders.add(folder);
  }

  /**
   * Ok with the folders above `path` that are missing, when nothing is at
   * `path` and no file stands where one of those folders should be.
   */
  const placeFor = (path: NotePath): Result<NotePath[], AlreadyExists | FileNotFound> => {
    if (files.has(path) || folders.has(path)) return err(new AlreadyExists(path));
    const above = foldersAbove(path);
    if (above.some((folder) => files.has(folder))) return err(new FileNotFound(path));
    return ok(above.filter((folder) => !folders.has(folder)));
  };

  /** Adds the folders, logging each as created by `actor`. */
  const addFolders = (missing: readonly NotePath[], actor: ActivityActor) => {
    for (const path of missing) {
      folders.add(path);
      logged({ type: "create", entry: { kind: "folder", path } }, actor);
    }
  };

  /** A note's text, when it is a note in UTF-8. */
  const noteText = (path: NotePath): string | undefined => {
    const file = files.get(path);
    if (file === undefined || !isNote(path)) return undefined;
    const text = decodeUtf8(file.content);
    return text._tag === "Ok" ? text.value : undefined;
  };

  /**
   * The notes whose links `plan` may change, at their paths before it:
   * those that move, and those with a link named as a file that moves.
   */
  const notesToCheck = (plan: MovePlan): NoteToCheck[] => {
    const names = namesAMoveChanges(plan);
    const moving = new Set(notesMovedBy(plan));
    return [...files.keys()].flatMap((path) => {
      const text = noteText(path);
      if (text === undefined) return [];
      const named = [...linkNamesIn(text)].some((name) => names.has(name));
      return named || moving.has(path) ? [{ path, text }] : [];
    });
  };

  /** Moves everything at or inside `from` to `to`, logged as one move by `actor`. */
  const moveEntries = (from: NotePath, to: NotePath, folder: boolean, actor: ActivityActor) => {
    for (const [path, file] of [...files].filter(([each]) => isWithin(each, from))) {
      files.delete(path);
      files.set(movedAlong(path, from, to), file);
    }
    for (const path of [...folders].filter((each) => isWithin(each, from))) {
      folders.delete(path);
      folders.add(movedAlong(path, from, to));
    }
    for (const [path, versions] of [...history].filter(([each]) => isWithin(each, from))) {
      history.delete(path);
      const moved = movedAlong(path, from, to);
      // With those of a file deleted there, in the order they were made.
      history.set(
        moved,
        [...(history.get(moved) ?? []), ...versions].toSorted((a, b) => madeAs(a) - madeAs(b)),
      );
    }
    logged({ type: folder ? "moveFolder" : "moveFile", from, to }, actor);
  };

  const entries = (): ListEntry[] => [
    ...[...folders].map((path): ListEntry => ({ kind: "folder", path })),
    ...[...files].map(([path, file]): ListEntry => ({
      kind: "file",
      path,
      version: file.version,
      hash: file.hash,
      modifiedAt: file.modifiedAt,
    })),
  ];

  /** The vault as `actor` uses it; its history tells actors apart by `device`. */
  const vaultAs = (actor: ActivityActor): ServerVault => {
    const device = `${actor.kind}:${actor.name ?? ""}`;
    return {
      apiVersion: async () => ok(API_VERSION),
      list: async () => ok({ entries: entries(), cursor: cursorAt(log.length) }),
      changesSince: async (cursor) => {
        const seen = seenAt(cursor);
        if (seen._tag === "Err") return seen;
        return ok({ changes: log.slice(seen.value), cursor: cursorAt(log.length) });
      },
      subscribe: async (cursor, listener) => {
        const seen = seenAt(cursor);
        if (seen._tag === "Err") return seen;
        subscribers.set(listener, { seen: seen.value });
        push();
        return ok(() => subscribers.delete(listener));
      },
      read: async (path) => {
        const file = files.get(path);
        if (file === undefined) return err(new FileNotFound(path));
        return ok({ content: file.content.slice(), version: file.version, hash: file.hash });
      },
      thumbnail: async (path) => {
        if (actor.kind === "integrationKey") return err(new Forbidden());
        const file = files.get(path);
        if (file === undefined) return err(new FileNotFound(path));
        return canHaveThumbnail(file.content, file.content.byteLength)
          ? ok({ content: plainThumbnail(file.hash), hash: file.hash })
          : err(new NoThumbnail(path, file.hash));
      },
      readMany: async (paths) =>
        ok(
          paths.flatMap((path): ReadNote[] => {
            const file = files.get(path);
            if (file === undefined || !isNote(path)) return [];
            const text = decodeUtf8(file.content);
            if (text._tag === "Err") return [];
            return [{ path, text: text.value, version: file.version, hash: file.hash }];
          }),
        ),
      // The size is checked first, as the real server checks it before it looks at the vault.
      write: async (path, content, expected) => {
        const within = withinLimit(path, content);
        if (within._tag === "Err") return within;
        const file = files.get(path);
        if (file === undefined) return err(new FileNotFound(path));
        if (file.version !== expected) return err(new VersionConflict(path, file.version));
        const { version, hash, modifiedAt } = store(path, content, device);
        logged({ type: "write", path, version, hash, modifiedAt, reason: "edit" }, actor);
        return ok({ version, hash, modifiedAt });
      },
      create: async (path, content, { conflictOf } = {}) =>
        gen(function* () {
          yield* withinLimit(path, content);
          addFolders(yield* placeFor(path), actor);
          const { version, hash, modifiedAt } = store(path, content, device, true);
          const entry = { kind: "file" as const, path, version, hash, modifiedAt };
          logged(
            conflictOf === undefined
              ? { type: "create", entry }
              : { type: "create", entry, conflictOf },
            actor,
          );
          return { version, hash, modifiedAt };
        }),
      createFolder: async (path) =>
        gen(function* () {
          addFolders([...(yield* placeFor(path)), path], actor);
        }),
      deleteFile: async (path, expected) => {
        const file = files.get(path);
        if (file === undefined) return err(new FileNotFound(path));
        if (file.version !== expected) return err(new VersionConflict(path, file.version));
        files.delete(path);
        trash.push({
          id: newId(),
          path,
          deletedAt: clock(),
          content: file.content,
          hash: file.hash,
          text: file.text,
        });
        logged({ type: "delete", path }, actor, "file");
        return ok(undefined);
      },
      move: async (from, to, options) => {
        if (to !== from && isWithin(to, from)) return panic(`Moving "${from}" inside itself`);
        const file = files.get(from);
        const folder = folders.has(from);
        if (file === undefined && (!folder || options.expected !== undefined)) {
          return err(new FileNotFound(from));
        }
        if (
          file !== undefined &&
          options.expected !== undefined &&
          file.version !== options.expected
        ) {
          return err(new VersionConflict(from, file.version));
        }
        const place = placeFor(to);
        if (place._tag === "Err") return place;
        const plan = planServerMove([...files.keys()], from, to);
        const toCheck = options.links === "rewrite" ? notesToCheck(plan) : [];
        addFolders(place.value, actor);
        moveEntries(from, to, folder, actor);
        const rewritten = rewriteLinks(plan, toCheck).map((rewrite): RewrittenNote => {
          const path = plan.moves.get(rewrite.path) ?? rewrite.path;
          const kept = files.get(path)?.modifiedAt;
          const content = encodeUtf8(rewrite.text);
          const { version, hash, modifiedAt } = store(path, content, device, false, kept);
          logged({ type: "write", path, version, hash, modifiedAt, reason: "renameLinks" }, actor);
          return { path, version, hash };
        });
        return ok({ rewritten });
      },
      deleteFolder: async (path) => {
        if (!folders.has(path)) return err(new FileNotFound(path));
        const inside = (entry: NotePath) => isWithin(entry, path) && entry !== path;
        if ([...files.keys(), ...folders].some(inside)) return err(new FolderNotEmpty(path));
        folders.delete(path);
        logged({ type: "delete", path }, actor, "folder");
        return ok(undefined);
      },
      search: async (query) => {
        // Notes are the `.md` files that are UTF-8, as the real server keeps their text.
        const notes = [...files].flatMap(([path, file]) => {
          if (!isNote(path)) return [];
          const text = decodeUtf8(file.content);
          return text._tag === "Ok" ? [{ path, text: text.value }] : [];
        });
        return ok(searchNotes(notes, query));
      },
      history: async (path) => {
        if (!files.has(path)) return err(new FileNotFound(path));
        purge();
        return ok(
          (history.get(path) ?? [])
            .map(({ id, savedAt, hash }): HistoryVersion => ({ id, savedAt, hash }))
            .toReversed(),
        );
      },
      readVersion: async (path, id) => {
        purge();
        const found = files.has(path)
          ? history.get(path)?.find((each) => each.id === id)
          : undefined;
        if (found === undefined) return err(new FileNotFound(path));
        return ok({ content: found.content.slice(), hash: found.hash });
      },
      restoreVersion: async (path, id, expected) => {
        purge();
        const file = files.get(path);
        const found = history.get(path)?.find((each) => each.id === id);
        if (file === undefined || found === undefined) return err(new FileNotFound(path));
        if (file.version !== expected) return err(new VersionConflict(path, file.version));
        const { version, hash, modifiedAt } = store(
          path,
          found.content,
          device,
          true,
          clock(),
          found.text,
        );
        logged({ type: "write", path, version, hash, modifiedAt, reason: "edit" }, actor);
        return ok({ version, hash, modifiedAt });
      },
      trash: async () => {
        purge();
        return ok(
          trash
            .map(({ id, path, deletedAt, hash }) => ({ id, path, deletedAt, hash }))
            .toReversed(),
        );
      },
      restoreTrashed: async (id) => {
        purge();
        const entry = trash.find((each) => each.id === id);
        if (entry === undefined) return err(new NotInTrash(id));
        const place = placeFor(entry.path);
        if (place._tag === "Err") return place;
        addFolders(place.value, actor);
        trash = trash.filter((each) => each !== entry);
        const { path } = entry;
        const { version, hash, modifiedAt } = store(
          path,
          entry.content,
          device,
          true,
          clock(),
          entry.text,
        );
        logged({ type: "create", entry: { kind: "file", path, version, hash, modifiedAt } }, actor);
        return ok({ path, version, hash, modifiedAt });
      },
      activity: async (query = {}) => {
        forgetOldChanges();
        const changes = activity.slice(forgotten);
        const problems = [...changes, ...reports].filter((entry) => isProblem(entry.event)).length;
        const before = query.before === undefined ? undefined : activityPlace(query.before);
        if (query.before !== undefined && before === undefined)
          return ok({ entries: [], problems });
        const placeOf = (entry: ActivityEntry) =>
          activityPlace(entry.id) ?? panic(`An activity ID is broken: ${entry.id}`);
        const kept = (entry: ActivityEntry) =>
          (before === undefined || isOlder(placeOf(entry), before)) &&
          (query.problems !== true || isProblem(entry.event));
        const reportsNewestFirst = reports
          .filter(kept)
          .toSorted((one, other) => (isOlder(placeOf(one), placeOf(other)) ? 1 : -1));
        // What is logged at or after `before`, which may hold saves an entry read before has.
        const newer =
          before === undefined || query.problems === true
            ? []
            : changes
                .filter(
                  (entry) =>
                    !isOlder(placeOf(entry), before) && entry.at < before.at + HISTORY_STEP_MS,
                )
                .toReversed();
        const page = mergedActivity(
          newestFirst(changes.filter(kept).toReversed(), reportsNewestFirst),
          activityLimit(query),
          sameActor,
          newer,
        );
        const last = page.entries.at(-1);
        return ok(
          page.more && last !== undefined
            ? { entries: page.entries, next: last.id, problems }
            : { entries: page.entries, problems },
        );
      },
      report: async (sent) => {
        if (actor.kind === "integrationKey") return err(new Forbidden());
        if (sent.length > REPORTS_MAX) return panic(`${sent.length} reports sent at once`);
        const now = clock();
        const since = changesKeptSince(now);
        for (const { id, at, event } of sent) {
          if (reported.has(id) || at < since) continue;
          reported.add(id);
          lastReport += 1;
          const loggedAt = Math.min(at, now);
          const entryId = activityId({ at: loggedAt, log: "report", seq: lastReport });
          reports.push({ id: entryId, at: loggedAt, actor, event });
        }
        return ok(undefined);
      },
    };
  };

  return {
    ...vaultAs({ kind: "device", name: thisDevice }),
    asDevice: (name) => vaultAs({ kind: "device", name }),
    asIntegrationKey: (name) => vaultAs({ kind: "integrationKey", name }),
    subscribers: () => subscribers.size,
    dropConnections: () => {
      const dropped = [...subscribers.keys()];
      subscribers.clear();
      for (const listener of dropped) listener.lost();
    },
    forgetCursors: () => {
      era += 1;
      const dropped = [...subscribers.keys()];
      subscribers.clear();
      for (const listener of dropped) listener.lost();
    },
  };
};
