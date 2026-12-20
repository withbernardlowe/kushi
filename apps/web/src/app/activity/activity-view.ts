// How the activity log (活動紀錄) reads on screen: entries grouped by day,
// each a time, a sentence whose paths are links, details, and who made it.
// No React here, so the wording stays in one place as more kinds of entry
// come (merged edits, conflict copies, reports).
import type { NotePath } from "@kushi/core/core/vault/index.ts";
import { isProblem } from "@kushi/core/sync/activity.ts";
import type { ActivityActor, ActivityEntry } from "@kushi/core/sync/protocol.ts";

/** A piece of an entry's sentence: text, or a path that opens its file. */
export type SentencePart =
  | { readonly _tag: "Text"; readonly text: string }
  | { readonly _tag: "File"; readonly path: NotePath };

/** An entry as the screen shows it. */
export type EntryView = {
  readonly id: string;
  /** The time it happened, "HH:MM". */
  readonly time: string;
  readonly sentence: readonly SentencePart[];
  /** A line under the sentence, absent when there is nothing more to say. */
  readonly detail?: string;
  /** Who made it. */
  readonly actor: string;
  /** Whether it is a problem (問題), marked as one. */
  readonly problem: boolean;
};

/** A day of the log: its heading, and its entries, newest first. */
export type DayView = { readonly label: string; readonly entries: readonly EntryView[] };

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long a deleted file stays in the trash: the entry says so while it can be restored. */
const TRASH_KEPT_MS = 30 * DAY_MS;

const text = (value: string): SentencePart => ({ _tag: "Text", text: value });
const file = (path: NotePath): SentencePart => ({ _tag: "File", path });

const startOfDay = (date: Date): number =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

const dateLabel = (date: Date, today: Date): string => {
  const monthDay = `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  return date.getFullYear() === today.getFullYear()
    ? monthDay
    : `${date.getFullYear()} 年 ${monthDay}`;
};

/** The heading of the day `date` is on: 今天, 昨天, or the date alone. */
export const dayLabel = (date: Date, today: Date): string => {
  const daysAgo = Math.round((startOfDay(today) - startOfDay(date)) / DAY_MS);
  const label = dateLabel(date, today);
  if (daysAgo === 0) return `今天 · ${label}`;
  if (daysAgo === 1) return `昨天 · ${label}`;
  return label;
};

const timeLabel = (date: Date): string =>
  `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;

/** Who made a change, as the log names them. */
export const actorLabel = (actor: ActivityActor): string => {
  if (actor.kind === "integrationKey") {
    return actor.name === undefined ? "已撤銷的整合金鑰" : `整合金鑰「${actor.name}」`;
  }
  return actor.name ?? "已撤銷授權的裝置";
};

/** What happened, in a sentence, and what more there is to say. */
const told = (entry: ActivityEntry, now: Date): { sentence: SentencePart[]; detail?: string } => {
  const { event } = entry;
  switch (event.type) {
    case "create":
      return event.kind === "file"
        ? { sentence: [text("建立 "), file(event.path)] }
        : { sentence: [text(`建立目錄 ${event.path}`)] };
    case "write":
      return event.reason === "renameLinks"
        ? { sentence: [text("改了 "), file(event.path)], detail: "改名時更新了裡面的連結" }
        : { sentence: [text("改了 "), file(event.path)] };
    case "delete":
      if (event.kind === "folder") return { sentence: [text(`刪除目錄 ${event.path}`)] };
      return now.getTime() - entry.at < TRASH_KEPT_MS
        ? { sentence: [text(`刪除 ${event.path}`)], detail: "在垃圾桶裡，30 天內可以還原。" }
        : { sentence: [text(`刪除 ${event.path}`)] };
    case "moveFile":
      return { sentence: [text(`把 ${event.from} 搬到 `), file(event.to)] };
    case "moveFolder":
      return { sentence: [text(`把目錄 ${event.from} 搬到 ${event.to}`)] };
    case "conflictCopy":
      return {
        sentence: [file(event.from), text(" 兩邊都改過，這台裝置的版本另存成 "), file(event.path)],
      };
    default:
      return { sentence: [] };
  }
};

/** `entries`, newest first, grouped by the day they happened on, as seen `now`. */
export const daysOf = (entries: readonly ActivityEntry[], now: Date): DayView[] => {
  const days: { label: string; entries: EntryView[] }[] = [];
  for (const entry of entries) {
    const date = new Date(entry.at);
    const label = dayLabel(date, now);
    const { sentence, detail } = told(entry, now);
    const view: EntryView = {
      id: entry.id,
      time: timeLabel(date),
      sentence,
      ...(detail === undefined ? {} : { detail }),
      actor: actorLabel(entry.actor),
      problem: isProblem(entry.event),
    };
    const last = days.at(-1);
    if (last?.label === label) last.entries.push(view);
    else days.push({ label, entries: [view] });
  }
  return days;
};

/** What a change was done to, counted: 1 篇筆記, 1 個檔案, or 1 個目錄. */
const counted = (kind: "file" | "folder", path: NotePath): string => {
  if (kind === "folder") return "1 個目錄";
  return path.endsWith(".md") ? "1 篇筆記" : "1 個檔案";
};

/** What happened, said short enough for the sync status: no paths, only how many. */
const summed = (entry: ActivityEntry): string | undefined => {
  const { event } = entry;
  switch (event.type) {
    case "create":
      return `建立 ${counted(event.kind, event.path)}`;
    case "write":
      return `改了 ${counted("file", event.path)}`;
    case "delete":
      return `刪除 ${counted(event.kind, event.path)}`;
    case "moveFile":
      return `搬了 ${counted("file", event.to)}`;
    case "moveFolder":
      return `搬了 ${counted("folder", event.to)}`;
    case "conflictCopy":
      return "另存 1 份衝突副本";
    default:
      return undefined;
  }
};

/**
 * The latest entry of the log, summed up after the sync status's link to
 * it, as seen `now`: 「最近：09:12 改了 1 篇筆記」, the day before the time
 * when it was not today. Undefined for a kind of entry this app does not know.
 */
export const latestSummary = (entry: ActivityEntry, now: Date): string | undefined => {
  const what = summed(entry);
  if (what === undefined) return undefined;
  const date = new Date(entry.at);
  const daysAgo = Math.round((startOfDay(now) - startOfDay(date)) / DAY_MS);
  const day = daysAgo === 0 ? "" : daysAgo === 1 ? "昨天 " : `${dateLabel(date, now)} `;
  return `最近：${day}${timeLabel(date)} ${what}`;
};
