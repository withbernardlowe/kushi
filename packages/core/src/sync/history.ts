// How a Kushi server keeps the past (歷史版本) and what was deleted (垃圾桶):
// the rules the in-memory server and the Worker share, so both keep the same
// versions for the same writes.
import { taskStorePath } from "../core/tasks/task-store-path.ts";
import type { ContentHash } from "./protocol.ts";

/** How long a history version takes writes from the same device before a new one starts. */
export const HISTORY_STEP_MS = 10 * 60 * 1000;

/**
 * How long a history version of the task store (任務庫) takes writes,
 * whichever device makes them. A day is 24 hours from the version's start,
 * not a date: the server knows no time zone, and with UTC dates one day where
 * the user is could hold two versions.
 */
const TASK_STORE_STEP_MS = 24 * 60 * 60 * 1000;

/** How long an attachment's old versions, and a deleted file in the trash, are kept. */
export const KEPT_MS = 30 * 24 * 60 * 60 * 1000;

/** The newest history version of a file, as far as the rule below cares. */
export type NewestVersion = {
  /** When the version started: the write that made it. */
  readonly startedAt: number;
  /** The device that wrote it last. */
  readonly device: string;
  /** The hash of its content. */
  readonly hash: ContentHash;
};

/**
 * Whether a write to `path` by `device` at `now` starts a new history version,
 * rather than replacing the newest one: when there is none, when it started
 * more than ten minutes ago, or when another device wrote it. So typing with
 * autosave keeps one version per ten minutes, not one per save. The task
 * store starts one a day at most: it is written with every task ticked, on
 * any device, and keeps the history of each task itself.
 *
 * A newest version that does not hold what is written over, whose hash is
 * `over`, is another file's, deleted from here before this one was moved in:
 * it is never replaced.
 */
export const startsNewVersion = (
  path: string,
  newest: NewestVersion | undefined,
  over: ContentHash | undefined,
  device: string,
  now: number,
): boolean => {
  if (newest === undefined || newest.hash !== over) return true;
  const age = now - newest.startedAt;
  if (path === taskStorePath) return age >= TASK_STORE_STEP_MS;
  return newest.device !== device || age >= HISTORY_STEP_MS;
};

/** The time before which what `KEPT_MS` keeps is gone. */
export const keptSince = (now: number): number => now - KEPT_MS;

/**
 * How long the change log (變更紀錄) keeps a change, and so the activity
 * log (活動紀錄) shows it. A cursor from before the oldest change kept is
 * CursorExpired: its client lists the vault from scratch.
 */
export const CHANGES_KEPT_MS = 90 * 24 * 60 * 60 * 1000;

/** The time before which the change log has forgotten what changed. */
export const changesKeptSince = (now: number): number => now - CHANGES_KEPT_MS;
