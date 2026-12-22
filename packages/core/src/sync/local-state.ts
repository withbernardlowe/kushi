// What a Local Copy (本機副本) keeps in its folder's `.kushi/local/`, which
// never syncs: the binding to a vault on a server, and where the last sync
// left off. The CLI and the app read and write the same files in the same
// format, so either can take over a folder the other bound. No token goes
// here: git or another sync tool may carry the folder away.
import { isRecord } from "../lib/record/index.ts";
import { LOCAL_STATE_FOLDER } from "./excluded-paths.ts";
import {
  EMPTY_MIRROR_BASE,
  type MirrorBase,
  type ModificationTimes,
  type SkippedPath,
  type UnsentConflictCopies,
} from "./mirror.ts";
import { NO_REPORT_STATE, parseReportState, type ReportState } from "./reports.ts";

/** The binding's file, from the folder's root. */
export const LOCAL_BINDING_PATH = `${LOCAL_STATE_FOLDER}/binding.json`;
/** The sync state's file, from the folder's root. */
export const LOCAL_SYNC_STATE_PATH = `${LOCAL_STATE_FOLDER}/state.json`;

/** Which server (its origin) and vault (its ID) a folder mirrors. */
export type LocalBinding = { readonly server: string; readonly vault: string };

/** Where a folder's last sync left off. */
export type LocalSyncState = {
  readonly cursor: string | undefined;
  readonly base: MirrorBase;
  /** What the last sync left as it was. */
  readonly skipped: readonly SkippedPath[];
  /** What the syncs reported (回報) and not yet resolved, and the reports not sent yet. */
  readonly reports: ReportState;
  /** The conflict copies to mark as such when they go to the server. */
  readonly unsentConflictCopies: UnsentConflictCopies;
  /** When each file of `base` was last modified, as the server has it; for listing offline. */
  readonly modifiedAt: ModificationTimes;
};

export const EMPTY_LOCAL_SYNC_STATE: LocalSyncState = {
  cursor: undefined,
  base: EMPTY_MIRROR_BASE,
  skipped: [],
  reports: NO_REPORT_STATE,
  unsentConflictCopies: {},
  modifiedAt: {},
};

/** A binding or a sync state as the file holds it: indented JSON ending in a newline. */
export const localStateText = (value: LocalBinding | LocalSyncState): string =>
  `${JSON.stringify(value, null, 2)}\n`;

/** The binding in `value`, parsed JSON; undefined when it is not one. */
export const parseLocalBinding = (value: unknown): LocalBinding | undefined => {
  if (!isRecord(value)) return undefined;
  const server = value["server"];
  const vault = value["vault"];
  return typeof server === "string" && typeof vault === "string" ? { server, vault } : undefined;
};

const parseSkipped = (value: unknown): SkippedPath[] =>
  Array.isArray(value)
    ? value.flatMap((entry): SkippedPath[] => {
        if (!isRecord(entry) || typeof entry["path"] !== "string") return [];
        const reason = entry["reason"];
        if (
          reason !== "cannotHold" &&
          reason !== "caseClash" &&
          reason !== "kindClash" &&
          reason !== "changedDuringSync"
        ) {
          return [];
        }
        const detail = entry["detail"];
        return [
          typeof detail === "string"
            ? { path: entry["path"], reason, detail }
            : { path: entry["path"], reason },
        ];
      })
    : [];

const parseUnsentConflictCopies = (value: unknown): UnsentConflictCopies =>
  isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      )
    : {};

const parseModificationTimes = (value: unknown): ModificationTimes =>
  isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).filter(
          (entry): entry is [string, number] => typeof entry[1] === "number",
        ),
      )
    : {};

/** The sync state in `value`, parsed JSON; undefined when it is not one. */
export const parseLocalSyncState = (value: unknown): LocalSyncState | undefined => {
  const base = isRecord(value) ? value["base"] : undefined;
  if (!isRecord(value) || !isRecord(base) || !isRecord(base["files"])) return undefined;
  const files = Object.fromEntries(
    Object.entries(base["files"]).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
  const folders = Array.isArray(base["folders"])
    ? base["folders"].filter((entry): entry is string => typeof entry === "string")
    : [];
  const cursor = value["cursor"];
  return {
    cursor: typeof cursor === "string" ? cursor : undefined,
    base: { files, folders },
    skipped: parseSkipped(value["skipped"]),
    reports: parseReportState(value["reports"]),
    unsentConflictCopies: parseUnsentConflictCopies(value["unsentConflictCopies"]),
    modifiedAt: parseModificationTimes(value["modifiedAt"]),
  };
};
