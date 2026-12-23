// The single-file sync (單檔同步): brings only the files Kushi changed in line
// with the server, listing neither side, so the work does not grow with the
// vault. It leaves the same files and sync state as a full sync
// (`syncMirror`), and does only what is certain: it settles no conflict and
// makes no conflict copy (衝突副本). For anything else its answer is
// `NeedsFullSync`, and the caller runs the full sync.
//
// What makes it safe is the version on the server that a write is based on.
// It is known together with the hash of its content, and used only when that
// is what both sides held after the last sync: the server then takes the
// write only while it still has that content. A file is created only where the
// server has nothing, and deleted only when Kushi deleted it here: one that is
// merely gone may have moved, which only the full sync can tell.
import {
  type AsyncResult,
  err,
  fail,
  gen,
  match,
  ok,
  type Result,
  unreachable,
} from "../lib/result/index.ts";
import { sha256Hex } from "../lib/sha256/index.ts";
import {
  type AlreadyExists,
  type FileNotFound,
  foldersAbove,
  type NotePath,
} from "../core/vault/index.ts";
import { type ExcludedPaths, excludedPathsIn, IGNORE_FILE_PATH } from "./excluded-paths.ts";
import { exceededLimit, SIZE_LIMITS, type SizeLimits } from "./limits.ts";
import type { LocalFolder, LocalFolderFailed } from "./local-folder.ts";
import type { LocalSyncState } from "./local-state.ts";
import {
  byPath,
  type KnownFiles,
  type MirrorBase,
  type MirrorError,
  nfc,
  type ServerFile,
  toPath,
} from "./mirror.ts";
import type {
  ChangeEvent,
  ContentHash,
  RequestError,
  ServerVault,
  TooLarge,
  VersionConflict,
  Written,
} from "./protocol.ts";
import { sendReports } from "./reports.ts";
import { noSyncRun, type SyncRun } from "./sync-log.ts";
import { noSentChanges, notingSent, type SentChanges } from "./sent-changes.ts";

/** Why the single-file sync leaves a file to the full sync. */
export type FullSyncReason =
  /** No sync of the folder has finished yet. */
  | "neverSynced"
  /** The rules (`.kushi/ignore`) changed, or are not certain. */
  | "rulesChanged"
  /** The rules exclude the file. */
  | "excluded"
  /** A conflict copy is still to be sent. */
  | "unsentConflictCopy"
  /** An earlier sync left the file as it was, or unsynced. */
  | "leftBefore"
  /** The file is new, in a folder both sides did not hold after the last sync. */
  | "newFolder"
  /** No file is there, and Kushi did not delete one: it moved, another program deleted it, or it is a folder. */
  | "goneHere"
  /** A file gone from its path may be the new one at another, which keeps its history. */
  | "moved"
  /** Another file has the same name but for case, where that does not tell them apart. */
  | "caseClash"
  /** A folder was at the file's path. */
  | "kindClash"
  /** The file is over its size limit. */
  | "tooLarge"
  /** What version the server has is not known. */
  | "unknownVersion"
  /** The server has another version, no file there, or one where it is new here: changed on both sides. */
  | "changedThere"
  /** The server failed on the file, and may have taken it or not. */
  | "serverFailed"
  // Only when receiving (`receiveChanges`):
  /** A change that is not of one file: a move, or a folder's. */
  | "otherChange"
  /** This device sent a change of the file that the sync state does not hold. */
  | "sentBefore"
  /** The folder no longer holds what both sides held: changed on both sides. */
  | "changedHere"
  /** This device cannot hold a file by that name. */
  | "cannotHold"
  /** When the version the server has was modified is not known. */
  | "unknownTime";

/** The single-file sync is not certain what to do: the full sync is to run. */
export class NeedsFullSync {
  readonly _tag = "NeedsFullSync";
  constructor(
    readonly reason: FullSyncReason,
    readonly path?: string,
  ) {}
}

export type SyncFilesOptions = {
  readonly local: LocalFolder;
  readonly remote: ServerVault;
  /** Where the folder's last sync left off, read anew under the sync's lock. */
  readonly state: LocalSyncState;
  readonly known: KnownFiles;
  /** The files Kushi changed in the folder. */
  readonly paths: readonly NotePath[];
  /**
   * Those of `paths` (NFC) Kushi deleted, each with where it went in the
   * folder's trash. Asked as each file is looked at, so a change made
   * meanwhile counts.
   */
  readonly deleted: ReadonlyMap<string, NotePath>;
  /** The size limits a file is held to before it is sent; every deployment's by default. */
  readonly limits?: SizeLimits;
  /** Where to note what this sends, for the next full sync, until the state is kept. */
  readonly sent?: SentChanges;
  /** Told how the sync goes, for the Diagnostic Log. The caller started it, and ends it. */
  readonly run?: SyncRun;
};

/** What a single-file sync did, whether it got through every path or not. */
export type FilesSynced = {
  /**
   * The sync state with what was synced, to keep in the folder even when
   * `rest` is Err: what the server took is no longer a change made here.
   */
  readonly state: LocalSyncState;
  /** The files the server took, as it has them now. */
  readonly sent: readonly ServerFile[];
  /** The paths (NFC) of the files the server deleted. */
  readonly deleted: readonly NotePath[];
  /** The paths (NFC) at which the folder held, as it was read, what is synced now. */
  readonly settled: readonly NotePath[];
  /** Ok when that is all of them, else why it stopped. */
  readonly rest: Result<void, NeedsFullSync | MirrorError>;
};

/** What is to be done about one file: each kind of change the single-file sync takes. */
type Decision =
  /** The folder holds what both sides held after the last sync. */
  | { readonly _tag: "Nothing" }
  /** Only the file's content changed, and only here. */
  | {
      readonly _tag: "Modify";
      readonly content: Uint8Array<ArrayBuffer>;
      readonly onServer: ServerFile;
    }
  /** The file is new here, in a folder both sides hold. */
  | {
      readonly _tag: "Create";
      readonly content: Uint8Array<ArrayBuffer>;
      readonly hash: ContentHash;
    }
  /** Kushi deleted the file, which both sides held. */
  | { readonly _tag: "Delete"; readonly onServer: ServerFile };

/**
 * The rules that apply, when they are those of the last sync: the folder's
 * `.kushi/ignore` as it was synced, or the defaults where neither side has one.
 */
export const syncedRules = async (
  local: LocalFolder,
  state: LocalSyncState,
): AsyncResult<ExcludedPaths, NeedsFullSync | LocalFolderFailed> => {
  const changed = new NeedsFullSync("rulesChanged", IGNORE_FILE_PATH);
  const path = toPath(IGNORE_FILE_PATH);
  if (path === undefined || leftBefore(state, IGNORE_FILE_PATH)) return err(changed);
  const synced = state.base.files[IGNORE_FILE_PATH];
  const read = await local.read(path);
  if (read._tag === "Err") {
    if (read.error._tag !== "FileNotFound") return err(read.error);
    return synced === undefined ? ok(excludedPathsIn(undefined)) : err(changed);
  }
  if (sha256Hex(read.value) !== synced) return err(changed);
  return ok(excludedPathsIn(read.value));
};

/** Whether an earlier sync left the file at `raw` as it was, or unsynced. */
export const leftBefore = ({ skipped, reports }: LocalSyncState, raw: string): boolean =>
  [...skipped, ...reports.reported].some((file) => file.path === raw);

/** Whether another path synced, or left out of the sync, is `raw` but for case. */
export const clashesInCase = ({ base, skipped }: LocalSyncState, raw: string): boolean => {
  const lower = raw.toLowerCase();
  const clashes = (other: string) => other !== raw && other.toLowerCase() === lower;
  return (
    Object.keys(base.files).some(clashes) ||
    base.folders.some(clashes) ||
    skipped.some((file) => clashes(file.path))
  );
};

/**
 * What to do about the file at `path` (NFC): the one place where a kind of
 * change is told, by what the folder and the last sync hold. Whatever is not
 * certainly one of `Decision` is `NeedsFullSync`.
 */
const decide = async (
  { local, known, deleted, limits = SIZE_LIMITS }: SyncFilesOptions,
  state: LocalSyncState,
  rules: ExcludedPaths,
  path: NotePath,
): AsyncResult<Decision, NeedsFullSync | LocalFolderFailed> => {
  const unsure = (reason: FullSyncReason) => err(new NeedsFullSync(reason, path));
  if (path === IGNORE_FILE_PATH) return unsure("rulesChanged");
  if (rules.isExcluded(path, "file")) return unsure("excluded");
  if (leftBefore(state, path)) return unsure("leftBefore");
  if (state.base.folders.includes(path)) return unsure("kindClash");
  if (!local.caseSensitive && clashesInCase(state, path)) return unsure("caseClash");
  const synced = state.base.files[path];
  const onServer = known.get(path);
  const read = await local.read(path);
  if (read._tag === "Err") {
    if (read.error._tag !== "FileNotFound") return err(read.error);
    const trashed = deleted.get(path);
    if (trashed === undefined) return unsure("goneHere");
    // Where the trash is synced too, the file moved there.
    if (!rules.isExcluded(nfc(trashed), "file")) return unsure("moved");
    // Made and deleted since the last sync.
    if (synced === undefined) return ok({ _tag: "Nothing" });
    if (onServer?.hash !== synced) return unsure("unknownVersion");
    return ok({ _tag: "Delete", onServer });
  }
  const content = read.value;
  const hash = sha256Hex(content);
  if (hash === synced) return ok({ _tag: "Nothing" });
  if (exceededLimit(path, content, limits) !== undefined) return unsure("tooLarge");
  if (synced === undefined) {
    const inSynced = foldersAbove(path).every((folder) => state.base.folders.includes(folder));
    return inSynced ? ok({ _tag: "Create", content, hash }) : unsure("newFolder");
  }
  if (onServer?.hash !== synced) return unsure("unknownVersion");
  return ok({ _tag: "Modify", content, onServer });
};

/**
 * Whether each of `paths` is certain by itself and none may have moved to
 * another. Asked before anything is sent: once one end of a move is on the
 * server, or gone from it, the full sync cannot tell it was one, and the
 * file's history is lost. It keeps no content, as there may be many files.
 */
const allCertain = (
  options: SyncFilesOptions,
  rules: ExcludedPaths,
  paths: readonly NotePath[],
): AsyncResult<void, NeedsFullSync | LocalFolderFailed> =>
  gen(async function* () {
    const created = new Set<ContentHash>();
    const deleted: ServerFile[] = [];
    for (const path of paths) {
      const change = yield* await decide(options, options.state, rules, path);
      if (change._tag === "Create") created.add(change.hash);
      else if (change._tag === "Delete") deleted.push(change.onServer);
    }
    const moved = deleted.find((file) => created.has(file.hash));
    if (moved !== undefined) return yield* fail(new NeedsFullSync("moved", nfc(moved.path)));
    return undefined;
  });

/** Why a change the server did not take stops the single-file sync. */
export const refused = (
  path: NotePath,
  error: VersionConflict | AlreadyExists | FileNotFound | TooLarge | RequestError,
): NeedsFullSync | MirrorError => {
  const unsure = (reason: FullSyncReason) => () => new NeedsFullSync(reason, path);
  const stops = (failed: RequestError): MirrorError => failed;
  return match<typeof error, NeedsFullSync | MirrorError>(error, {
    VersionConflict: unsure("changedThere"),
    AlreadyExists: unsure("changedThere"),
    FileNotFound: unsure("changedThere"),
    TooLarge: unsure("tooLarge"),
    // Only this file fails: the full sync tries it again, and reports it when it still does.
    ServerFailed: unsure("serverFailed"),
    Unauthenticated: stops,
    Forbidden: stops,
    IncompatibleApiVersion: stops,
    ServerUnreachable: stops,
  });
};

const sorted = <T>(entries: Iterable<[string, T]>): Record<string, T> =>
  Object.fromEntries([...entries].toSorted(([a], [b]) => byPath(a, b)));

/** The sync state once both sides hold the file at `raw` as `written`, or none there when undefined. */
export const stateWith = (
  state: LocalSyncState,
  raw: string,
  written: Written | undefined,
): LocalSyncState => {
  const files = new Map(Object.entries(state.base.files));
  if (written === undefined) files.delete(raw);
  else files.set(raw, written.hash);
  const modifiedAt = new Map(Object.entries(state.modifiedAt));
  if (written?.modifiedAt === undefined) modifiedAt.delete(raw);
  else modifiedAt.set(raw, written.modifiedAt);
  return {
    ...state,
    base: { ...state.base, files: sorted(files) },
    modifiedAt: sorted(modifiedAt),
  };
};

/**
 * `state` once the reports (回報) that could not be sent before are, as a
 * full sync does; those that still cannot stay in it.
 */
export const withReportsSent = async (
  remote: ServerVault,
  state: LocalSyncState,
): Promise<LocalSyncState> => {
  const { reported, unsent } = state.reports;
  if (unsent.length === 0) return state;
  return { ...state, reports: { reported, unsent: await sendReports(remote, unsent) } };
};

/**
 * Syncs the files at `paths`, changed here, and nothing else, listing
 * neither side. It sends nothing unless it is certain of them all, and stops
 * at the first the server does not take, or that fails. The state's cursor stays: the changes after it, those made here
 * too, are told again to whoever follows from it, and known by content.
 */
export const syncFiles = async (given: SyncFilesOptions): Promise<FilesSynced> => {
  const { run = noSyncRun } = given;
  const local = run.folder(given.local);
  const options: SyncFilesOptions = { ...given, local };
  const remote = notingSent(run.server(options.remote), options.sent ?? noSentChanges());
  let state = options.state;
  const sent: ServerFile[] = [];
  const deleted: NotePath[] = [];
  const settled: NotePath[] = [];
  const ended = (rest: FilesSynced["rest"]): FilesSynced => ({
    state,
    sent,
    deleted,
    settled,
    rest,
  });
  /** Takes in that the server has the file at `path`, spelled `spelled` there, as `written`. */
  const took = (path: NotePath, spelled: NotePath, written: Written) => {
    state = stateWith(state, path, written);
    sent.push({ path: spelled, version: written.version, hash: written.hash });
  };

  run.step("compare");
  if (state.cursor === undefined) return ended(err(new NeedsFullSync("neverSynced")));
  const [copy] = Object.keys(state.unsentConflictCopies);
  if (copy !== undefined) return ended(err(new NeedsFullSync("unsentConflictCopy", copy)));
  const rules = await syncedRules(local, state);
  if (rules._tag === "Err") return ended(rules);

  const paths = [...new Set(options.paths.map(nfc))].flatMap((raw) => toPath(raw) ?? []);
  run.found(paths.length);
  // One file alone is looked at once, below.
  if (paths.length > 1) {
    const certain = await allCertain(options, rules.value, paths);
    if (certain._tag === "Err") return ended(certain);
  }

  for (const path of paths) {
    run.step("compare");
    const decided = await decide(options, state, rules.value, path);
    if (decided._tag === "Err") return ended(decided);
    const change = decided.value;
    run.step("transfer");
    switch (change._tag) {
      case "Nothing":
        break;
      case "Modify": {
        const { content, onServer } = change;
        const written = await remote.write(onServer.path, content, onServer.version);
        if (written._tag === "Err") return ended(err(refused(path, written.error)));
        took(path, onServer.path, written.value);
        break;
      }
      case "Create": {
        const written = await remote.create(path, change.content);
        if (written._tag === "Err") return ended(err(refused(path, written.error)));
        took(path, path, written.value);
        break;
      }
      case "Delete": {
        const { onServer } = change;
        const gone = await remote.deleteFile(onServer.path, onServer.version);
        if (gone._tag === "Err") return ended(err(refused(path, gone.error)));
        state = stateWith(state, path, undefined);
        deleted.push(path);
        break;
      }
      default:
        return unreachable(change);
    }
    settled.push(path);
    run.fileDone();
  }

  run.step("reports");
  state = await withReportsSent(remote, state);
  return ended(ok(undefined));
};

/**
 * Takes a change the server pushed into `known`, in place, when what it
 * says of a file is what both sides hold (`base`). A version known to hold
 * just that stays: the push may be late, of an earlier save with the same
 * content.
 */
export const learnFrom = (
  known: Map<string, ServerFile>,
  base: MirrorBase,
  change: ChangeEvent,
): void => {
  const file =
    change.type === "write"
      ? change
      : change.type === "create" && change.entry.kind === "file"
        ? change.entry
        : undefined;
  if (file === undefined) {
    // Deleted, here too: no version of it is left to write over.
    if (change.type === "delete" && base.files[nfc(change.path)] === undefined) {
      known.delete(nfc(change.path));
    }
    return;
  }
  const { path, version, hash } = file;
  const raw = nfc(path);
  if (base.files[raw] === hash && known.get(raw)?.hash !== hash) {
    known.set(raw, { path, version, hash });
  }
};
