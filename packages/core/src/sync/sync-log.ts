// What the Diagnostic Log (診斷紀錄) says of syncs: how long each step took,
// how much was sent and fetched, what asked for it, how it ended, and where
// one that never ends stands. The engine (`syncMirror`, `syncFiles`,
// `receiveChanges`) tells a `SyncRun` how it goes; whoever runs the engine
// starts the run, tells what it does around the engine, and ends it.
//
// It only watches. The server and the folder are watched by handing on the
// very promises they gave, so what the sync awaits, in which order, and what
// it gets are the same with and without it.
import { parseNotePath } from "../core/vault/index.ts";
import type { AsyncResult, Result } from "../lib/result/index.ts";
import {
  type DiagnosticId,
  type ErrorTag,
  errorTagOf,
  fileAt,
  folderAt,
  type NewEvent,
  type Operation,
  type Recorder,
  type RecordedPath,
  type StepOf,
} from "./diagnostics/index.ts";
import {
  type FILE_ACTIONS,
  FULL_SYNC_REASONS,
  type LEFT_REASONS,
  type SYNC_SCOPES,
  SYNC_TRIGGERS,
} from "./diagnostics/kinds/sync.ts";
import type { FolderListing, LocalFolder } from "./local-folder.ts";
import type { ServerVault } from "./protocol.ts";

export type SyncScope = (typeof SYNC_SCOPES)[number];
export type SyncTrigger = (typeof SYNC_TRIGGERS)[number];
export type LoggedFullSyncReason = (typeof FULL_SYNC_REASONS)[number];
type FileAction = (typeof FILE_ACTIONS)[number];
type LeftReason = (typeof LEFT_REASONS)[number];

/**
 * A sync that takes longer is told of as it runs, and by itself; so is a look
 * at the folder. Waiting for another sync told of in the same log is not
 * counted: that is the other's time.
 */
const SLOW_MS = 1_000;
/** One request or change to one file that takes longer is told of by itself. */
export const SLOW_FILE_MS = 5_000;
/** How long nothing gets any further before a sync is stalled (卡住). */
const STALLED_MS = 30_000;
/**
 * How often that is looked at. A look come late counts for no more than this:
 * the computer slept, or the browser held the tab back.
 */
const CHECK_MS = 5_000;
/** Syncs with nothing to do are told of together after this long, or before the next that had. */
const IDLE_MS = 10 * 60_000;

/** An expected error, whose tag is one of a fixed set the types know, not any text. */
type Tagged<Tag extends string> = { readonly _tag: Tag } & (string extends Tag ? never : unknown);

export type SyncLogOptions = {
  readonly recorder: Recorder;
  /** The vault's ID, where the recorder does not add it. */
  readonly vault?: DiagnosticId | undefined;
  /** A monotonic clock, in milliseconds: `performance.now`. The recorder's `elapsed` too. */
  readonly elapsed: () => number;
  /** Runs `run` in `ms`; gives what cancels it. */
  readonly after: (ms: number, run: () => void) => () => void;
};

/** One sync, from when it is asked for until it ends. */
export type SyncRun = {
  /** The operation's ID, for its requests; undefined when nothing is recorded. */
  readonly id: DiagnosticId | undefined;
  /** From now until the next step or the end, time counts to `name`. */
  readonly step: (name: StepOf<"Sync">) => void;
  /**
   * Its turn has come: which kind of sync it is, all that asked for it by
   * now, and, of a full one, why it is not of single files.
   */
  readonly begin: (about: {
    readonly scope: SyncScope;
    readonly triggers: Iterable<SyncTrigger>;
    readonly fullSyncReason?: LoggedFullSyncReason | undefined;
  }) => void;
  /** Ends it with how it went. Only the first end counts. */
  readonly end: <Tag extends string>(result: Result<unknown, Tagged<Tag>>) => void;
  /** Ends it once `going`, which is given back as it is, does; also when that is a defect. */
  readonly until: <T, E, Tag extends string>(
    going: AsyncResult<T, E & Tagged<Tag>>,
  ) => AsyncResult<T, E & Tagged<Tag>>;
  /**
   * Forgets it: there was no sync after all. When its start was told of
   * already it ends instead, with `as`, or as `dropped`.
   */
  readonly drop: <Tag extends string>(as?: Result<unknown, Tagged<Tag>>) => void;

  // What the engine tells of.
  /** `server`, watched: each request is progress, and counted. */
  readonly server: (server: ServerVault) => ServerVault;
  /** `folder`, watched the same way. */
  readonly folder: <Folder extends LocalFolder>(folder: Folder) => Folder;
  /** What listing the folder took. The engine tells of its own; the first told counts. */
  readonly listed: (listing: FolderListing | undefined) => void;
  /** There are `differing` files to go through, of `files` on either side. */
  readonly found: (differing: number, files?: number) => void;
  /** One of them is gone through. */
  readonly fileDone: () => void;
  readonly conflictCopy: () => void;
  /** The file or folder at `path` is left as it was. */
  readonly left: (path: string, reason: LeftReason, kind?: "file" | "folder") => void;
};

/** What the syncs of one folder are recorded with. */
export type SyncLog = {
  /** Starts a sync, asked for by `triggers`: before it waits for its turn, when it has to. */
  readonly start: (triggers?: Iterable<SyncTrigger>) => SyncRun;
  /** A look at the folder took `ms`; it is recorded when it found a change, or took long. */
  readonly looked: (trigger: "look" | "return", ms: number, changed: boolean) => void;
  /** Records the syncs with nothing to do so far, not waiting for more: before the program ends. */
  readonly flush: () => void;
};

/** Records nothing, and hands on the server and the folder themselves. */
export const noSyncRun: SyncRun = {
  id: undefined,
  step: () => undefined,
  begin: () => undefined,
  end: () => undefined,
  until: (going) => going,
  drop: () => undefined,
  server: (server) => server,
  folder: (folder) => folder,
  listed: () => undefined,
  found: () => undefined,
  fileDone: () => undefined,
  conflictCopy: () => undefined,
  left: () => undefined,
};

/** What a sync uses when it was given no log. */
export const noSyncLog: SyncLog = {
  start: () => noSyncRun,
  looked: () => undefined,
  flush: () => undefined,
};

const pathAt = (raw: unknown, kind: "file" | "folder", size?: number): RecordedPath | undefined => {
  const path = typeof raw === "string" ? parseNotePath(raw) : undefined;
  if (path?._tag !== "Ok") return undefined;
  return kind === "file" ? fileAt(path.value, size) : folderAt(path.value);
};

type Failure = { readonly error: ErrorTag | undefined; readonly status: number | undefined };

const failureOf = <Tag extends string>(error: Tagged<Tag>): Failure => ({
  error: errorTagOf(error),
  status: "status" in error && typeof error.status === "number" ? error.status : undefined,
});

/** The reasons a file is left that count as not synced (沒同步). */
const UNSYNCED: ReadonlySet<LeftReason> = new Set(["TooLarge", "ServerFailed", "ChangedElsewhere"]);

type FieldsOfSync = Parameters<Operation<"Sync">["end"]>[0];

type Idle = {
  readonly triggers: Set<SyncTrigger>;
  times: number;
  longestMs: number;
  totalMs: number;
  readonly cancel: () => void;
};

/** What of a file a watched call is about, to tell of when it fails or takes long. */
type FileCall = {
  readonly action: FileAction;
  readonly path: string;
  readonly to?: string;
  readonly kind?: "file" | "folder";
  readonly size?: number;
};

export const createSyncLog = (options: SyncLogOptions): SyncLog => {
  const { recorder, vault, elapsed, after } = options;
  const record = (event: NewEvent) => recorder.record({ ...event, vault });
  /** The syncs with nothing to do not told of yet. */
  const idle = new Map<SyncScope, Idle>();
  /** What the last full sync left as it was, by path, and why. */
  let leftBefore: ReadonlyMap<string, LeftReason> = new Map();
  /** How many syncs have their turn now, and until when the last that had it did. */
  let having = 0;
  let hadUntil = Number.NEGATIVE_INFINITY;

  const flushIdle = (scope: SyncScope): void => {
    const syncs = idle.get(scope);
    if (syncs === undefined) return;
    idle.delete(scope);
    syncs.cancel();
    const { times, longestMs, totalMs, triggers } = syncs;
    record({
      _tag: "IdleSyncs",
      scope,
      triggers: [...triggers],
      times,
      longestMs: Math.round(longestMs),
      totalMs: Math.round(totalMs),
    });
  };

  const addIdle = (scope: SyncScope, triggers: Iterable<SyncTrigger>, ms: number): void => {
    const syncs: Idle = idle.get(scope) ?? {
      triggers: new Set(),
      times: 0,
      longestMs: 0,
      totalMs: 0,
      cancel: after(IDLE_MS, () => flushIdle(scope)),
    };
    for (const trigger of triggers) syncs.triggers.add(trigger);
    syncs.times += 1;
    syncs.longestMs = Math.max(syncs.longestMs, ms);
    syncs.totalMs += ms;
    idle.set(scope, syncs);
  };

  const start: SyncLog["start"] = (askedBy = []) => {
    const operation = recorder.start("Sync", { vault });
    const { id } = operation;
    if (id === undefined) return noSyncRun;
    const recordHere = (event: NewEvent) => record({ ...event, operation: id });

    const began = elapsed();
    let scope: SyncScope | undefined;
    let triggers: readonly SyncTrigger[] = [...askedBy];
    let fullSyncReason: LoggedFullSyncReason | undefined;
    let step: StepOf<"Sync"> | undefined;
    const counts = {
      differing: 0,
      done: 0,
      uploaded: 0,
      uploadedBytes: 0,
      downloaded: 0,
      downloadedBytes: 0,
      deleted: 0,
      moved: 0,
      conflictCopies: 0,
      unsynced: 0,
      skipped: 0,
    };
    let files: number | undefined;
    let hashCacheHits: number | undefined;
    const left = new Map<string, LeftReason>();
    /** Whether it did, or tried to do, anything: then it is told of by itself. */
    let eventful = false;
    let ended = false;

    /** Whether it has its turn. */
    let has = false;
    let othersUntil = began;
    /** Until when it waited for another sync of this log, which tells of itself; else since it began. */
    const waitedForOthers = (): number => {
      if (!has) othersUntil = Math.max(othersUntil, having > 0 ? elapsed() : hadUntil);
      return othersUntil;
    };

    /** Whether its start is told: once it is known not to be one of many with nothing to do. */
    let told = false;
    const tellStart = () => {
      if (told) return;
      told = true;
      recordHere({
        _tag: "SyncStarted",
        scope,
        triggers,
        agoMs: Math.round(elapsed() - began),
        fullSyncReason,
      });
    };
    const happened = () => {
      eventful = true;
      if (scope === "full") tellStart();
    };
    const tellWhenSlow = () => {
      const early = waitedForOthers() + SLOW_MS - elapsed();
      if (early > 0) cancelTellStart = after(early, tellWhenSlow);
      else tellStart();
    };
    let cancelTellStart = after(SLOW_MS, tellWhenSlow);

    // Whether it stalled -----------------------------------------------------

    /** How long nothing got any further, as of `countedTo`, leaving out what was slept through. */
    let waited = 0;
    let countedTo = began;
    let checkedAt = began;
    let pausedMs = 0;
    let stalled = false;
    /** How far the folder is in listing itself, and how far it was when last looked at. */
    let listingProgress: (() => number) | undefined;
    let listedTo: number | undefined;
    const countTo = (now: number) => {
      waited += Math.min(now - countedTo, CHECK_MS);
      countedTo = now;
    };
    /** Counts what was slept through since this was last looked at. */
    const countPause = (now: number) => {
      const late = now - checkedAt - CHECK_MS;
      if (late > CHECK_MS) pausedMs += late;
      checkedAt = now;
    };
    const check = () => {
      const now = elapsed();
      const others = waitedForOthers();
      if (others > countedTo) progressed(others);
      countTo(now);
      countPause(now);
      const listed = listingProgress?.();
      if (listed !== listedTo) {
        listedTo = listed;
        progressed(now);
      }
      if (!stalled && waited >= STALLED_MS) {
        stalled = true;
        tellStart();
        recordHere({
          _tag: "SyncStalled",
          scope,
          step,
          waitedMs: Math.round(waited),
          differing: counts.differing,
          done: counts.done,
        });
      }
      cancelCheck = after(CHECK_MS, check);
    };
    let cancelCheck = after(CHECK_MS, check);
    const progressed = (now = elapsed()) => {
      if (ended) return;
      if (stalled) {
        countTo(now);
        stalled = false;
        recordHere({ _tag: "SyncResumed", scope, step, waitedMs: Math.round(waited) });
      }
      waited = 0;
      countedTo = now;
    };

    // How it ends ------------------------------------------------------------

    /** Ends what runs by the clock; false when it had ended already. */
    const stop = (): boolean => {
      if (ended) return false;
      progressed();
      countPause(elapsed());
      ended = true;
      if (has) {
        having -= 1;
        hadUntil = elapsed();
      }
      cancelTellStart();
      cancelCheck();
      return true;
    };
    const endAs = (outcome: FieldsOfSync["outcome"], why: Partial<FieldsOfSync> = {}) => {
      if (!stop()) return;
      if (outcome === "ok" && scope === "full") {
        const before = leftBefore;
        eventful ||=
          left.size !== before.size || [...left.keys()].some((path) => !before.has(path));
        leftBefore = left;
      }
      if (outcome === "ok" && scope !== undefined && !eventful && !told && pausedMs === 0) {
        addIdle(scope, triggers, elapsed() - waitedForOthers());
        return;
      }
      if (scope !== undefined) flushIdle(scope);
      if (scope === "full") tellStart();
      operation.end({
        scope,
        triggers,
        outcome,
        fullSyncReason,
        ...why,
        ...(pausedMs > 0 ? { pausedMs: Math.round(pausedMs) } : {}),
        files,
        ...counts,
        hashCacheHits,
      });
    };
    const end: SyncRun["end"] = (result) => {
      if (result._tag === "Ok") return endAs("ok");
      const { error } = result;
      if (error._tag !== "NeedsFullSync") return endAs("failed", failureOf(error));
      return endAs("needsFullSync", {
        fullSyncReason: FULL_SYNC_REASONS.find(
          (reason) => "reason" in error && reason === error.reason,
        ),
        path: "path" in error ? pathAt(error.path, "file") : undefined,
      });
    };

    // The server and the folder, watched -------------------------------------

    /**
     * `call`, watched. The promise it gives is handed on itself, and looked
     * at before whoever awaits it goes on.
     */
    const watching =
      <Args extends readonly unknown[], T, E extends { readonly _tag: string }>(
        call: (...args: Args) => AsyncResult<T, E>,
        {
          about,
          done,
        }: {
          /** The file it is about. */
          readonly about?: (...args: Args) => FileCall;
          readonly done?: (value: T, ...args: Args) => void;
        },
        asFailure: (error: E) => Failure,
      ) =>
      (...args: Args): AsyncResult<T, E> => {
        const asked = elapsed();
        const answer = call(...args);
        const answered = (result: Result<T, E>) => {
          if (ended) return;
          progressed();
          if (result._tag === "Ok") done?.(result.value, ...args);
          if (about === undefined) return;
          const { action, path, to, kind = "file", size } = about(...args);
          // Reading what is not there is how a sync finds out that it is gone.
          const gone =
            result._tag === "Err" &&
            result.error._tag === "FileNotFound" &&
            (action === "readHere" || action === "download");
          const failure = result._tag === "Err" && !gone ? asFailure(result.error) : undefined;
          const durationMs = Math.round(elapsed() - asked);
          if (failure === undefined && durationMs <= SLOW_FILE_MS) return;
          if (failure !== undefined) happened();
          recordHere({
            _tag: "SyncFile",
            action,
            path: pathAt(path, kind, size),
            ...(to === undefined ? {} : { to: pathAt(to, kind) }),
            durationMs,
            ...failure,
          });
        };
        void answer.then(answered).catch(() => undefined);
        return answer;
      };
    const changed = () => happened();
    const deleted = () => {
      counts.deleted += 1;
      happened();
    };
    const moved = () => {
      counts.moved += 1;
      happened();
    };
    const sent = (size: number) => {
      counts.uploaded += 1;
      counts.uploadedBytes += size;
      happened();
    };

    const server: SyncRun["server"] = (watched) => ({
      ...watched,
      list: watching(watched.list, {}, failureOf),
      changesSince: watching(watched.changesSince, {}, failureOf),
      report: watching(watched.report, {}, failureOf),
      read: watching(
        watched.read,
        {
          about: (path) => ({ action: "download", path }),
          done: ({ content }) => {
            counts.downloaded += 1;
            counts.downloadedBytes += content.byteLength;
          },
        },
        failureOf,
      ),
      write: watching(
        watched.write,
        {
          about: (path, content) => ({ action: "upload", path, size: content.byteLength }),
          done: (_, _path, content) => sent(content.byteLength),
        },
        failureOf,
      ),
      create: watching(
        watched.create,
        {
          about: (path, content) => ({ action: "upload", path, size: content.byteLength }),
          done: (_, _path, content) => sent(content.byteLength),
        },
        failureOf,
      ),
      deleteFile: watching(
        watched.deleteFile,
        { about: (path) => ({ action: "deleteThere", path }), done: deleted },
        failureOf,
      ),
      move: watching(
        watched.move,
        {
          about: (path, to, { expected }) => ({
            action: "moveThere",
            path,
            to,
            kind: expected === undefined ? "folder" : "file",
          }),
          done: moved,
        },
        failureOf,
      ),
      createFolder: watching(watched.createFolder, { done: changed }, failureOf),
      deleteFolder: watching(watched.deleteFolder, { done: changed }, failureOf),
    });

    const listed: SyncRun["listed"] = (listing) => {
      if (listing !== undefined) hashCacheHits ??= listing.files - listing.hashed;
    };
    const folder: SyncRun["folder"] = (watched) => {
      ({ listingProgress } = watched);
      listedTo = listingProgress?.();
      return watchedFolder(watched);
    };
    const watchedFolder: SyncRun["folder"] = (watched) => ({
      ...watched,
      list: watching(watched.list, { done: () => listed(watched.lastListing?.()) }, failureOf),
      read: watching(watched.read, { about: (path) => ({ action: "readHere", path }) }, failureOf),
      write: watching(
        watched.write,
        {
          about: (path, content) => ({ action: "writeHere", path, size: content.byteLength }),
          done: changed,
        },
        failureOf,
      ),
      deleteFile: watching(
        watched.deleteFile,
        { about: (path) => ({ action: "deleteHere", path }), done: deleted },
        failureOf,
      ),
      rename: watching(
        watched.rename,
        {
          about: (path, to, expected) => ({
            action: "moveHere",
            path,
            to,
            kind: expected === undefined ? "folder" : "file",
          }),
          done: moved,
        },
        failureOf,
      ),
      createFolder: watching(watched.createFolder, { done: changed }, failureOf),
      deleteFolder: watching(watched.deleteFolder, { done: changed }, failureOf),
    });

    return {
      id,
      step: (name) => {
        if (ended) return;
        progressed();
        step = name;
        operation.step(name);
      },
      begin: (about) => {
        waitedForOthers();
        if (!has && !ended) having += 1;
        has = true;
        ({ scope, fullSyncReason } = { fullSyncReason: undefined, ...about });
        triggers = [...new Set([...triggers, ...about.triggers])];
      },
      end,
      until: (going) => {
        void going.then(end, () => endAs("crashed")).catch(() => undefined);
        return going;
      },
      drop: (as) => {
        if (!told) stop();
        else if (as === undefined) endAs("dropped");
        else end(as);
      },
      server,
      folder,
      listed,
      found: (differing, all) => {
        counts.differing = differing;
        files = all;
        // Those left as they were still differ, and are nothing new.
        if (scope === "full" && differing > leftBefore.size) tellStart();
      },
      fileDone: () => {
        counts.done += 1;
        progressed();
      },
      conflictCopy: () => {
        counts.conflictCopies += 1;
      },
      left: (path, reason, kind = "file") => {
        if (UNSYNCED.has(reason)) counts.unsynced += 1;
        else counts.skipped += 1;
        left.set(path, reason);
        // What the server failed on is told of with the request that did.
        if (leftBefore.get(path) === reason || reason === "ServerFailed") return;
        happened();
        recordHere({
          _tag: "SyncFile",
          action: "leave",
          path: pathAt(path, kind),
          durationMs: 0,
          reason,
        });
      },
    };
  };

  return {
    start,
    looked: (trigger, ms, changed) => {
      if (!changed && ms <= SLOW_MS) return;
      record({ _tag: "FolderLook", trigger, changed, durationMs: Math.round(ms) });
    },
    flush: () => {
      for (const scope of [...idle.keys()]) flushIdle(scope);
    },
  };
};
