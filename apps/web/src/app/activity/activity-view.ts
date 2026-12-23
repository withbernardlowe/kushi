// How the activity log (活動紀錄) reads on screen: entries grouped by day,
// each a time, a sentence whose paths are links, details, and who made it.
// No React here, so the wording stays in one place as more kinds of entry
// come (merged edits, conflict copies, reports).
import { taskStorePath } from "@kushi/core/core/tasks/index.ts";
import { folderOf, type NotePath } from "@kushi/core/core/vault/index.ts";
import { unreachable } from "@kushi/core/lib/result/index.ts";
import { isProblem } from "@kushi/core/sync/activity.ts";
import { tooLargeLabel } from "@kushi/core/sync/limits.ts";
import type {
  ActivityActor,
  ActivityEntry,
  ImportFailedReason,
  ReportEvent,
  ResolvedHow,
  UnsyncedReason,
} from "@kushi/core/sync/protocol.ts";

/** A piece of an entry's sentence: text, a path that opens its file, or 任務, which opens the task page. */
export type SentencePart =
  | { readonly _tag: "Text"; readonly text: string }
  | { readonly _tag: "File"; readonly path: NotePath }
  | { readonly _tag: "Tasks" };

/** An entry as the screen shows it. */
export type EntryView = {
  readonly id: string;
  /** The time it happened, "HH:MM". */
  readonly time: string;
  readonly sentence: readonly SentencePart[];
  /** A line under the sentence, absent when there is nothing more to say. */
  readonly detail?: string;
  /**
   * What is listed under it, each item a sentence of its own: the notes a
   * rename rewrote the links of (each opening its note), or the files an
   * import left out, with why.
   */
  readonly list?: { readonly label: string; readonly items: readonly (readonly SentencePart[])[] };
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
const file = (path: NotePath): SentencePart => {
  if (path === taskStorePath) return { _tag: "Tasks" };
  // Kushi opens nothing else in there: a conflict copy of the tasks, say.
  return path.startsWith(".kushi/") ? text(path) : { _tag: "File", path };
};

/** `sentence` without the spaces that set a path apart where 任務, a word, is in its place. */
const spaced = (sentence: readonly SentencePart[]): readonly SentencePart[] =>
  sentence.map((part, index) => {
    if (part._tag !== "Text") return part;
    const { text: value } = part;
    const before = sentence[index - 1]?._tag === "Tasks" ? value.trimStart() : value;
    return text(sentence[index + 1]?._tag === "Tasks" ? before.trimEnd() : before);
  });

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

/** How a move reads: 改名成 when it stays in its folder, 搬到 when it leaves it. */
const movedTo = (from: NotePath, to: NotePath): string =>
  folderOf(from) === folderOf(to) ? "改名成" : "搬到";

/** What a move adds when it rewrote links: the sentence's end, and the list under it. */
const rewrote = (
  rewritten: readonly NotePath[] | undefined,
): { end: SentencePart[]; list?: EntryView["list"] } =>
  rewritten === undefined || rewritten.length === 0
    ? { end: [] }
    : {
        end: [text(`，並更新了 ${rewritten.length} 篇筆記裡的連結`)],
        list: { label: "更新了連結的筆記", items: rewritten.map((path) => [file(path)]) },
      };

/** Why a file of an import did not come in, as the list under the import says. */
const importFailedText = (reason: ImportFailedReason): string => {
  switch (reason._tag) {
    case "TooLarge":
      return tooLargeLabel(reason.size, reason.limit);
    case "Unreadable":
      return "讀不到這個檔案";
    case "Exists":
      return "同一個位置已經有檔案";
    case "WriteFailed":
      return "沒辦法寫進筆記庫";
    default:
      return unreachable(reason);
  }
};

/** What an import's report says: how many files came in, and the files left out under it. */
const importedTold = (
  event: ReportEvent & { type: "imported" },
  vaultName: string,
): { sentence: SentencePart[]; list?: EntryView["list"] } => {
  const folder = event.folder ?? vaultName;
  const left = event.notImported === 0 ? "" : `，${event.notImported} 個沒匯入`;
  const sentence = [text(`匯入「${folder}」：${event.imported} 個檔案${left}`)];
  if (event.notImported === 0) return { sentence };
  const unlisted = event.notImported - event.failed.length;
  // Not in the vault, so not links.
  const items = [
    ...event.failed.map(({ path, reason }) => [text(`${path}：${importFailedText(reason)}`)]),
    ...(unlisted > 0 ? [[text(`還有 ${unlisted} 個`)]] : []),
  ];
  return { sentence, list: { label: "沒匯入的檔案", items } };
};

/**
 * What a report (回報) says, a file that did not sync, one no longer so, or
 * an import done, and what more there is to say.
 */
const reported = (
  event: ReportEvent,
  vaultName: string,
): { sentence: SentencePart[]; detail?: string; list?: EntryView["list"] } => {
  switch (event.type) {
    case "imported":
      return importedTold(event, vaultName);
    case "unsynced": {
      const { reason, keptIn } = event;
      if (reason._tag === "ServerFailed") {
        return {
          sentence: [file(event.path), text(" 同步失敗")],
          detail: `伺服器出錯（${reason.status}），之後會自動再試。`,
        };
      }
      if (reason._tag === "ChangedElsewhere") {
        return {
          sentence: [file(event.path), text(" 沒有刪除")],
          detail: "離線時刪除了它，但別的裝置在那之後改過，所以留著。",
        };
      }
      const kept = keptIn === undefined ? "" : `留在電腦上的「${keptIn}」目錄裡。`;
      return {
        sentence: [file(event.path), text(" 沒同步")],
        detail: `${tooLargeLabel(reason.size, reason.limit)}。${kept}`,
      };
    }
    case "resolved":
      switch (event.how) {
        case "synced":
          return { sentence: [file(event.path), text(" 已同步")] };
        case "excluded":
          return {
            sentence: [file(event.path), text(" 不再同步")],
            detail: "排除規則（.kushi/ignore）排除了它。",
          };
        case "deleted":
          // Gone, so not a link.
          return { sentence: [text(`${event.path} 刪掉了，不必再同步`)] };
        case "reasonChanged":
          return {
            sentence: [file(event.path), text(" 沒同步的原因變了")],
            detail: "新的原因在較新的那一筆。",
          };
        default:
          return unreachable(event.how);
      }
    default:
      return unreachable(event);
  }
};

/** What happened, in a sentence, and what more there is to say. */
const told = (
  entry: ActivityEntry,
  now: Date,
  vaultName: string,
): { sentence: SentencePart[]; detail?: string; list?: EntryView["list"] } => {
  const { event } = entry;
  switch (event.type) {
    case "create":
      return event.kind === "file"
        ? { sentence: [text("建立 "), file(event.path)] }
        : { sentence: [text(`建立目錄 ${event.path}`)] };
    case "write": {
      if (event.reason === "renameLinks") {
        return { sentence: [text("改了 "), file(event.path)], detail: "改名時更新了裡面的連結" };
      }
      // Saves merged into one entry tell the time they span.
      const since = entry.since === undefined ? undefined : timeLabel(new Date(entry.since));
      const until = timeLabel(new Date(entry.at));
      const sentence = [text("改了 "), file(event.path)];
      return since === undefined || since === until
        ? { sentence }
        : { sentence, detail: `${since}–${until}` };
    }
    case "delete":
      if (event.kind === "folder") return { sentence: [text(`刪除目錄 ${event.path}`)] };
      return now.getTime() - entry.at < TRASH_KEPT_MS
        ? { sentence: [text(`刪除 ${event.path}`)], detail: "在垃圾桶裡，30 天內可以還原。" }
        : { sentence: [text(`刪除 ${event.path}`)] };
    case "moveFile": {
      const { end, list } = rewrote(event.rewritten);
      const sentence = [text(`把 ${event.from} ${movedTo(event.from, event.to)} `), file(event.to)];
      return { sentence: [...sentence, ...end], ...(list === undefined ? {} : { list }) };
    }
    case "moveFolder": {
      const { end, list } = rewrote(event.rewritten);
      const sentence = [text(`把目錄 ${event.from} ${movedTo(event.from, event.to)} ${event.to}`)];
      return { sentence: [...sentence, ...end], ...(list === undefined ? {} : { list }) };
    }
    case "conflictCopy":
      return {
        sentence: [file(event.from), text(" 兩邊都改過，這台裝置的版本另存成 "), file(event.path)],
      };
    case "unsynced":
    case "resolved":
    case "imported":
      return reported(event, vaultName);
    default:
      return unreachable(event);
  }
};

/**
 * `entries`, newest first, grouped by the day they happened on, as seen
 * `now`, in the vault named `vaultName` (what names its root).
 */
export const daysOf = (
  entries: readonly ActivityEntry[],
  now: Date,
  vaultName: string,
): DayView[] => {
  const days: { label: string; entries: EntryView[] }[] = [];
  for (const entry of entries) {
    const date = new Date(entry.at);
    const label = dayLabel(date, now);
    const { sentence, detail, list } = told(entry, now, vaultName);
    const view: EntryView = {
      id: entry.id,
      time: timeLabel(date),
      sentence: spaced(sentence),
      ...(detail === undefined ? {} : { detail }),
      ...(list === undefined ? {} : { list }),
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

/** How a report of a file not synced is summed up after what it was about. */
const unsyncedSummed = (reason: UnsyncedReason): string => {
  switch (reason._tag) {
    case "TooLarge":
      return "沒同步";
    case "ServerFailed":
      return "同步失敗";
    case "ChangedElsewhere":
      return "沒有刪除";
    default:
      return unreachable(reason);
  }
};

/** How a resolved report is summed up after what it was about. */
const resolvedSummed = (how: ResolvedHow): string => {
  switch (how) {
    case "synced":
      return "已同步";
    case "excluded":
    case "deleted":
      return "不再同步";
    case "reasonChanged":
      return "沒同步的原因變了";
    default:
      return unreachable(how);
  }
};

/** What happened, said short enough for the sync status: no paths, only how many. */
const summed = (entry: ActivityEntry): string => {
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
    case "unsynced":
      return `${counted("file", event.path)}${unsyncedSummed(event.reason)}`;
    case "resolved":
      return `${counted("file", event.path)}${resolvedSummed(event.how)}`;
    case "imported":
      return `匯入 ${event.imported} 個檔案${event.notImported === 0 ? "" : `，${event.notImported} 個沒匯入`}`;
    default:
      return unreachable(event);
  }
};

/**
 * The latest entry of the log, summed up after the sync status's link to
 * it, as seen `now`: 「最近：09:12 改了 1 篇筆記」, the day before the time
 * when it was not today.
 */
export const latestSummary = (entry: ActivityEntry, now: Date): string => {
  const what = summed(entry);
  const date = new Date(entry.at);
  const daysAgo = Math.round((startOfDay(now) - startOfDay(date)) / DAY_MS);
  const day = daysAgo === 0 ? "" : daysAgo === 1 ? "昨天 " : `${dateLabel(date, now)} `;
  return `最近：${day}${timeLabel(date)} ${what}`;
};
