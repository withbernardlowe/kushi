import { panic } from "../../lib/result/index.ts";
import type { TaskStatus } from "./task.ts";

/**
 * A day a task is on: a date as `YYYY-MM-DD`, on the calendar of whoever
 * made the plan, with no time zone. Comparing two as text puts them in order.
 */
export type Day = string;

const MS_A_DAY = 86_400_000;

/** The day as a moment to count with; undefined when `text` is no date in the calendar. */
const momentOf = (text: string): Date | undefined => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return undefined;
  const moment = new Date(`${text}T00:00:00.000Z`);
  // 02-30 may be read as 03-02 rather than refused.
  return Number.isNaN(moment.getTime()) || moment.toISOString().slice(0, 10) !== text
    ? undefined
    : moment;
};

export const isDay = (text: string): text is Day => momentOf(text) !== undefined;

const twoDigits = (value: number): string => String(value).padStart(2, "0");

/** The day it is at `moment` where this device is. */
export const localDay = (moment: Date): Day =>
  [
    String(moment.getFullYear()).padStart(4, "0"),
    twoDigits(moment.getMonth() + 1),
    twoDigits(moment.getDate()),
  ].join("-");

/** When the day after that of `moment` begins where this device is: days are not all 24 hours. */
export const nextMidnight = (moment: Date): Date =>
  new Date(moment.getFullYear(), moment.getMonth(), moment.getDate() + 1);

/** The day `count` days after `day` on the calendar. */
const daysAfter = (day: Day, count: number): Day => {
  const moment = momentOf(day) ?? panic(`not a day: ${day}`);
  moment.setUTCDate(moment.getUTCDate() + count);
  return moment.toISOString().slice(0, 10);
};

/** A day offered by its name, wherever a task's day is chosen. */
export type QuickDay = { readonly name: string; readonly day: Day };

/** 今天, 明天 and 下週一, the first Monday after today: on a Monday, the one a week away. */
export const quickDays = (today: Day): readonly QuickDay[] => {
  const weekday = (momentOf(today) ?? panic(`not a day: ${today}`)).getUTCDay();
  return [
    { name: "今天", day: today },
    { name: "明天", day: daysAfter(today, 1) },
    { name: "下週一", day: daysAfter(today, (8 - weekday) % 7 || 7) },
  ];
};

const monthAndDayOf = (moment: Date): string =>
  `${moment.getUTCMonth() + 1}/${moment.getUTCDate()}`;

/** A day as 「12/28」, for beside a name that says the rest. */
export const monthAndDay = (day: Day): string =>
  monthAndDayOf(momentOf(day) ?? panic(`not a day: ${day}`));

const WEEKDAYS = ["週日", "週一", "週二", "週三", "週四", "週五", "週六"];

/**
 * How a task's day reads in its row: 今天, 明天, 「12/21 過期」 for an open
 * task's day gone by, 「12/28 週一」 for a later one, and the date alone for
 * a finished task. The year only when the day is a year or more away.
 */
export const dayLabel = (day: Day, today: Day, status: TaskStatus): string => {
  const moment = momentOf(day);
  const now = momentOf(today);
  if (moment === undefined || now === undefined) return day;
  const away = Math.round((moment.getTime() - now.getTime()) / MS_A_DAY);
  if (away === 0) return "今天";
  if (away === 1) return "明天";
  const short = monthAndDayOf(moment);
  const date = Math.abs(away) < 365 ? short : `${moment.getUTCFullYear()}/${short}`;
  if (status !== "open") return date;
  return away < 0 ? `${date} 過期` : `${date} ${WEEKDAYS[moment.getUTCDay()] ?? ""}`;
};
