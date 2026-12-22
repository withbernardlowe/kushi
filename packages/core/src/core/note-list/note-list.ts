import { compareNames, isInDotEntry, isNote, type NotePath } from "../vault/index.ts";

/** A file of the vault as the note list reads it; a `VaultFile` is one. */
export type NoteListFile = {
  readonly path: NotePath;
  /** When its content was last modified, in milliseconds since the epoch; absent when not known. */
  readonly modifiedAt?: number | undefined;
};

export type NoteGroupTitle = "今天" | "昨天" | "過去 7 天" | "本月" | "今年" | "更早";

/** A note as the note list shows it. */
export type ListedNote = {
  readonly path: NotePath;
  /** When it was last modified, as shown on its row; undefined when not known. */
  readonly time: string | undefined;
};

/** Notes modified in the same stretch of time, last modified first; never empty. */
export type NoteGroup = {
  readonly title: NoteGroupTitle;
  readonly notes: readonly ListedNote[];
};

export type NoteListOptions = {
  /** Every file of the vault, in any order; those that are not notes are left out. */
  readonly files: readonly NoteListFile[];
  /** The time now (`Clock.now`); days, months and years are in local time. */
  readonly now: Date;
};

/** Before every time there is, so a note whose time is not known comes last. */
const UNKNOWN = Number.NEGATIVE_INFINITY;

const modifiedAtOf = (file: NoteListFile): number => file.modifiedAt ?? UNKNOWN;

const byLastModified = (a: NoteListFile, b: NoteListFile): number => {
  const [aTime, bTime] = [modifiedAtOf(a), modifiedAtOf(b)];
  return aTime === bTime ? compareNames(a.path, b.path) : aTime > bTime ? -1 : 1;
};

const isListed = ({ path }: NoteListFile): boolean => isNote(path) && !isInDotEntry(path);

/** When the day `daysBack` days before `now`'s starts, in local time. */
const startOfDay = (now: Date, daysBack = 0): number =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysBack).getTime();

/** When the past 7 days (過去 7 天) start. */
const startOfPastWeek = (now: Date): number => startOfDay(now, 7);

/**
 * Each group with the time it starts at, latest first: a note is in the
 * first one that starts no later than it was modified. Early in a month or
 * a year, the past 7 days start before the month or the year does.
 */
const groupStarts = (now: Date): readonly (readonly [NoteGroupTitle, number])[] => [
  ["今天", startOfDay(now)],
  ["昨天", startOfDay(now, 1)],
  ["過去 7 天", startOfPastWeek(now)],
  ["本月", new Date(now.getFullYear(), now.getMonth(), 1).getTime()],
  ["今年", new Date(now.getFullYear(), 0, 1).getTime()],
  ["更早", UNKNOWN],
];

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * How a note's row says when it was modified. The past 7 days always have
 * the month and day, early in a year too, when some are last year's. A time ahead of `now` (another
 * device's clock, or a server's, runs fast) reads as just now.
 */
const timeText = (modifiedAt: number | undefined, now: Date): string | undefined => {
  if (modifiedAt === undefined) return undefined;
  const elapsed = now.getTime() - modifiedAt;
  if (elapsed < MINUTE_MS) return "剛剛";
  if (modifiedAt >= startOfDay(now)) {
    return elapsed < HOUR_MS
      ? `${Math.floor(elapsed / MINUTE_MS)} 分鐘`
      : `${Math.floor(elapsed / HOUR_MS)} 小時`;
  }
  if (modifiedAt >= startOfDay(now, 1)) return "昨天";
  const modified = new Date(modifiedAt);
  return modifiedAt >= startOfPastWeek(now) || modified.getFullYear() === now.getFullYear()
    ? `${modified.getMonth() + 1}/${modified.getDate()}`
    : `${modified.getFullYear()}/${modified.getMonth() + 1}`;
};

/**
 * The note list (筆記清單): the vault's notes, last modified first, in
 * groups by how long ago that was. Dot entries and what is under them are
 * left out, as in the file tree.
 */
export const noteList = ({ files, now }: NoteListOptions): readonly NoteGroup[] => {
  const starts = groupStarts(now);
  const titleOf = (file: NoteListFile): NoteGroupTitle =>
    starts.find(([, start]) => modifiedAtOf(file) >= start)?.[0] ?? "更早";
  const grouped = Map.groupBy(files.filter(isListed).toSorted(byLastModified), titleOf);
  return [...grouped].map(([title, notes]) => ({
    title,
    notes: notes.map(({ path, modifiedAt }) => ({ path, time: timeText(modifiedAt, now) })),
  }));
};
