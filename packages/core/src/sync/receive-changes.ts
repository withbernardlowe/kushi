// The receiving side of the single-file sync (單檔同步): takes into the
// folder the files other devices changed, as the server pushes them, listing
// neither side. Like `syncFiles` it leaves what a full sync would, and does
// only what is certain; for the rest its answer is `NeedsFullSync`.
//
// It writes over files and deletes them, so two things are looked at anew
// for each: what the server has now, as a push may be late, and, right
// before the change, whether the folder still holds what both sides held
// after the last sync (`LocalFolder.write` and `deleteFile` compare).
import { err, match, ok, type Result, unreachable } from "../lib/result/index.ts";
import { sha256Hex } from "../lib/sha256/index.ts";
import { foldersAbove, type NotePath } from "../core/vault/index.ts";
import { alreadySynced } from "./already-synced.ts";
import { type ExcludedPaths, IGNORE_FILE_PATH } from "./excluded-paths.ts";
import type { LocalFolder, LocalFolderFailed } from "./local-folder.ts";
import type { LocalSyncState } from "./local-state.ts";
import { type MirrorBase, type MirrorError, nfc, type ServerFile, toPath } from "./mirror.ts";
import { noSyncRun, type SyncRun } from "./sync-log.ts";
import { isSent, type SentChanges } from "./sent-changes.ts";
import type {
  ChangeEvent,
  Changes,
  ReadFile,
  ServerVault,
  ServerVersion,
  WithModifiedAt,
} from "./protocol.ts";
import {
  clashesInCase,
  type FullSyncReason,
  learnFrom,
  leftBefore,
  NeedsFullSync,
  refused,
  stateWith,
  syncedRules,
  withReportsSent,
} from "./sync-files.ts";

export type ReceiveOptions = {
  readonly local: LocalFolder;
  readonly remote: ServerVault;
  /** Where the folder's last sync left off, read anew under the sync's lock. */
  readonly state: LocalSyncState;
  /** The versions on the server, brought up to date in place. */
  readonly known: Map<string, ServerFile>;
  /** What the server pushed, oldest first. */
  readonly changes: Changes;
  /** What this device sent and `state` does not hold: a push of it is not another device's change. */
  readonly sent?: SentChanges;
  /** Told how the sync goes, for the Diagnostic Log. The caller started it, and ends it. */
  readonly run?: SyncRun;
};

/** What was taken in, whether that is every change or not. */
export type ChangesReceived = {
  /** The sync state with what was taken in, to keep in the folder even when `rest` is Err. */
  readonly state: LocalSyncState;
  /** The paths (NFC) synced otherwise than before: written, deleted, or only of another time. */
  readonly received: readonly NotePath[];
  /** Ok when the folder has every change now, else why it stopped. */
  readonly rest: Result<void, NeedsFullSync | MirrorError>;
};

/** What a change says of one file; undefined for a move or a folder's change. */
const fileIn = (
  change: ChangeEvent,
  base: MirrorBase,
): ({ readonly path: NotePath; readonly version?: ServerVersion } & WithModifiedAt) | undefined => {
  switch (change.type) {
    case "write":
      return change;
    case "create":
      return change.entry.kind === "file" ? change.entry : undefined;
    case "delete":
      return base.folders.includes(nfc(change.path)) ? undefined : change;
    case "moveFile":
    case "moveFolder":
      return undefined;
    default:
      return unreachable(change);
  }
};

/** Why the file at `path` (NFC) is not certain to be this sync's to change; undefined when it is. */
const doubtAbout = (
  local: LocalFolder,
  state: LocalSyncState,
  rules: ExcludedPaths,
  path: NotePath,
): FullSyncReason | undefined => {
  const { files, folders } = state.base;
  const above = foldersAbove(path);
  if (path === IGNORE_FILE_PATH) return "rulesChanged";
  if (leftBefore(state, path)) return "leftBefore";
  if (rules.isExcluded(path, "file")) return "excluded";
  if (folders.includes(path)) return "kindClash";
  if (!local.caseSensitive && [...above, path].some((each) => clashesInCase(state, each))) {
    return "caseClash";
  }
  // A folder is a change of its own: made here, it would be in no sync state.
  if (files[path] === undefined && above.some((folder) => !folders.includes(folder))) {
    return "newFolder";
  }
  return undefined;
};

/**
 * Takes `changes` into the folder: those it has already are passed over,
 * whoever synced them. It stops at the first it is not certain about, and
 * begins none when one is of a kind it does not take (a move, a folder).
 * The state's cursor stays, as in `syncFiles`.
 */
export const receiveChanges = async (options: ReceiveOptions): Promise<ChangesReceived> => {
  const { known, changes, run = noSyncRun } = options;
  const local = run.folder(options.local);
  const remote = run.server(options.remote);
  let state = options.state;
  const received = new Set<NotePath>();
  const ended = (rest: ChangesReceived["rest"]): ChangesReceived => ({
    state,
    received: [...received],
    rest,
  });

  run.step("compare");
  run.found(changes.changes.length);
  if (state.cursor === undefined) return ended(err(new NeedsFullSync("neverSynced")));
  for (const change of changes.changes) {
    if (fileIn(change, state.base) !== undefined) continue;
    if (await alreadySynced(remote, state.base, new Set(), change)) continue;
    return ended(err(new NeedsFullSync("otherChange")));
  }

  /** The rules, once a change is to be made; what else holds for all of them is looked at then too. */
  let certain: Result<ExcludedPaths, NeedsFullSync | LocalFolderFailed> | undefined;
  const makeCertain = async () => {
    const [copy] = Object.keys(state.unsentConflictCopies);
    return copy === undefined
      ? syncedRules(local, state)
      : err(new NeedsFullSync("unsentConflictCopy", copy));
  };

  /** When the server says `version` of the file at `path` was modified: pushed here, or not yet. */
  const timeOf = async (path: NotePath, version: ServerVersion): Promise<number | undefined> => {
    const timeIn = (events: readonly ChangeEvent[]) =>
      events
        .map((event) => fileIn(event, state.base))
        .find((file) => file?.path === path && file.version === version)?.modifiedAt;
    const pushed = timeIn(changes.changes);
    if (pushed !== undefined) return pushed;
    const since = await remote.changesSince(changes.cursor);
    return since._tag === "Ok" ? timeIn(since.value.changes) : undefined;
  };

  /** Brings the file at `path` in the folder in line with the server. */
  const take = async (
    change: ChangeEvent,
    file: NonNullable<ReturnType<typeof fileIn>>,
    path: NotePath,
  ): Promise<ChangesReceived["rest"]> => {
    const unsure = (reason: FullSyncReason) => err(new NeedsFullSync(reason, path));
    const before = known.get(path);
    const synced = state.base.files[path];
    let read: Awaited<ReturnType<ServerVault["read"]>> | undefined;
    const readNow = async () => {
      read = await remote.read(file.path);
      if (read._tag === "Ok") {
        const { version, hash } = read.value;
        known.set(path, { path: file.path, version, hash });
      }
      return read;
    };

    const left = new Set(leftBefore(state, path) ? [path] : []);
    if (await alreadySynced({ read: readNow }, state.base, left, change)) {
      learnFrom(known, state.base, change);
      // Saved again as it was: only its time is new. A late push has an earlier one.
      const { version, modifiedAt } = file;
      if (
        synced !== undefined &&
        read === undefined &&
        version !== undefined &&
        modifiedAt !== undefined &&
        modifiedAt > (state.modifiedAt[path] ?? 0)
      ) {
        state = stateWith(state, path, { version, hash: synced, modifiedAt });
        known.set(path, { path: file.path, version, hash: synced });
        received.add(path);
      }
      return ok(undefined);
    }

    certain ??= await makeCertain();
    if (certain._tag === "Err") return certain;
    const doubt = doubtAbout(local, state, certain.value, path);
    // To a sync, an excluded file does not exist: there is nothing to do.
    if (doubt === "excluded" && synced === undefined) return ok(undefined);
    if (doubt !== undefined) return unsure(doubt);
    if (options.sent !== undefined && isSent(options.sent, path)) return unsure("sentBefore");
    // The server may hold the name in NFC and in NFD, two files that are one here.
    if (before !== undefined && before.path !== file.path) return unsure("caseClash");

    const now = read ?? (await readNow());
    if (now._tag === "Ok") return write(file.path, path, synced, now.value);
    if (now.error._tag !== "FileNotFound") return err(refused(path, now.error));
    // Pushed as written, and gone by now: what became of it is yet to be pushed.
    if (change.type !== "delete" || synced === undefined) return unsure("changedThere");
    if (before === undefined) return unsure("unknownVersion");
    const deleted = await local.deleteFile(path, synced);
    if (deleted._tag === "Err") {
      return match<typeof deleted.error, ChangesReceived["rest"]>(deleted.error, {
        LocalChanged: () => unsure("changedHere"),
        LocalFolderFailed: (failed) => err(failed),
      });
    }
    state = stateWith(state, path, undefined);
    known.delete(path);
    received.add(path);
    return ok(undefined);
  };

  /** Writes `file`, at `there` on the server, over the folder's, if that is still as `synced`. */
  const write = async (
    there: NotePath,
    path: NotePath,
    synced: string | undefined,
    file: ReadFile,
  ): Promise<ChangesReceived["rest"]> => {
    const unsure = (reason: FullSyncReason) => err(new NeedsFullSync(reason, path));
    const { version, hash } = file;
    const modifiedAt = await timeOf(there, version);
    if (modifiedAt === undefined) return unsure("unknownTime");
    const written = await local.write(path, file.content, synced);
    const held = await match<typeof written, Promise<ChangesReceived["rest"]>>(written, {
      Ok: async () => ok(undefined),
      Err: ({ error }) =>
        match<typeof error, Promise<ChangesReceived["rest"]>>(error, {
          LocalFolderFailed: async (failed) => err(failed),
          CannotHoldName: async () => unsure("cannotHold"),
          LocalChanged: async () => {
            // It may be another file, spelled otherwise in case, that no sync state tells of.
            if (synced === undefined && !local.caseSensitive) return unsure("changedHere");
            // Changed here too: only the same change is no conflict.
            const here = await local.read(path);
            return here._tag === "Ok" && sha256Hex(here.value) === hash
              ? ok(undefined)
              : unsure("changedHere");
          },
        }),
    });
    if (held._tag === "Err") return held;
    state = stateWith(state, path, { version, hash, modifiedAt });
    received.add(path);
    return ok(undefined);
  };

  run.step("transfer");
  for (const change of changes.changes) {
    const file = fileIn(change, state.base);
    const path = file === undefined ? undefined : toPath(nfc(file.path));
    if (file === undefined || path === undefined) {
      run.fileDone();
      continue;
    }
    const taken = await take(change, file, path);
    if (taken._tag === "Err") return ended(taken);
    run.fileDone();
  }

  run.step("reports");
  if (received.size > 0) state = await withReportsSent(remote, state);
  return ended(ok(undefined));
};
