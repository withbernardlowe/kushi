// How a Kushi server keeps the past (歷史版本) and what was deleted (垃圾桶):
// the rules the in-memory server and the Worker share, so both keep the same
// versions for the same writes.

/** How long a history version takes writes from the same device before a new one starts. */
export const HISTORY_STEP_MS = 10 * 60 * 1000;

/** How long an attachment's old versions, and a deleted file in the trash, are kept. */
export const KEPT_MS = 30 * 24 * 60 * 60 * 1000;

/** The newest history version of a file, as far as the rule below cares. */
export type NewestVersion = {
  /** When the version started: the write that made it. */
  readonly startedAt: number;
  /** The device whose writes it holds. */
  readonly device: string;
};

/**
 * Whether a write by `device` at `now` starts a new history version, rather
 * than replacing the newest one: when there is none, when it started more
 * than ten minutes ago, or when another device wrote it. So typing with
 * autosave keeps one version per ten minutes, not one per save.
 */
export const startsNewVersion = (
  newest: NewestVersion | undefined,
  device: string,
  now: number,
): boolean =>
  newest === undefined || newest.device !== device || now - newest.startedAt >= HISTORY_STEP_MS;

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
