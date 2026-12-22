import {
  compareNames,
  folderOf,
  foldersTo,
  isInDotEntry,
  isNote,
  isWithin,
  nameOf,
  type NotePath,
} from "../vault/index.ts";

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
  /** Every folder of the vault, in any order, those with no notes included. */
  readonly folders: readonly NotePath[];
  /** The filter folder (篩選目錄): only the notes under it, at any level, are listed; undefined for the whole vault. */
  readonly filterFolder: NotePath | undefined;
  /** The time now (`Clock.now`); days, months and years are in local time. */
  readonly now: Date;
};

/** A step of the way to the filter folder. */
export type FilterPathSegment = {
  readonly name: string;
  /** The folder it stands for; undefined for the whole vault (全部). */
  readonly folder: NotePath | undefined;
};

/** A folder right in another. */
export type Subfolder = {
  readonly name: string;
  readonly folder: NotePath;
};

export type NoteListing = {
  /** The notes under the filter folder, last modified first. */
  readonly groups: readonly NoteGroup[];
  /** How many notes `groups` has in all. */
  readonly count: number;
  /** The way from the whole vault (全部), always first, to the filter folder, last. */
  readonly path: readonly FilterPathSegment[];
  /** The folders right in the filter folder, in the file tree's order, with or without notes. */
  readonly subfolders: readonly Subfolder[];
};

/** Before every time there is, so a note whose time is not known comes last. */
const UNKNOWN = Number.NEGATIVE_INFINITY;

const modifiedAtOf = (file: NoteListFile): number => file.modifiedAt ?? UNKNOWN;

/** Last modified first, files whose time is not known last; at the same time, in natural order. */
export const byLastModified = (a: NoteListFile, b: NoteListFile): number => {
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

const pathTo = (filterFolder: NotePath | undefined): readonly FilterPathSegment[] => {
  const folders = filterFolder === undefined ? [] : foldersTo(filterFolder);
  return [
    { name: "全部", folder: undefined },
    ...folders.map((folder) => ({ name: nameOf(folder), folder })),
  ];
};

/** The folders right in `parent` (the top when undefined), in the file tree's order, dot folders left out. */
export const subfoldersOf = (
  folders: readonly NotePath[],
  parent: NotePath | undefined,
): readonly Subfolder[] =>
  folders
    .filter((folder) => folderOf(folder) === parent && !isInDotEntry(folder))
    .map((folder) => ({ name: nameOf(folder), folder }))
    .toSorted((a, b) => compareNames(a.name, b.name));

/**
 * The note list (筆記清單): the notes under the filter folder, last modified
 * first, in groups by how long ago that was. Dot entries and what is under
 * them are left out, as in the file tree.
 */
export const noteList = ({ files, folders, filterFolder, now }: NoteListOptions): NoteListing => {
  const starts = groupStarts(now);
  const titleOf = (file: NoteListFile): NoteGroupTitle =>
    starts.find(([, start]) => modifiedAtOf(file) >= start)?.[0] ?? "更早";
  const listed = files.filter(
    (file) => isListed(file) && (filterFolder === undefined || isWithin(file.path, filterFolder)),
  );
  const grouped = Map.groupBy(listed.toSorted(byLastModified), titleOf);
  return {
    groups: [...grouped].map(([title, notes]) => ({
      title,
      notes: notes.map(({ path, modifiedAt }) => ({ path, time: timeText(modifiedAt, now) })),
    })),
    count: listed.length,
    path: pathTo(filterFolder),
    subfolders: subfoldersOf(folders, filterFolder),
  };
};
