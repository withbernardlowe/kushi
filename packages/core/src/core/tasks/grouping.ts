import type { Day } from "./days.ts";
import type { Task, TasksFile } from "./task.ts";

/** The groups of the task page (任務頁), each in the order it is shown in. */
export type TaskGroups = {
  /** 今天: today and before, by day, so the overdue ones come first. */
  readonly today: readonly Task[];
  /** 之後: by day. */
  readonly later: readonly Task[];
  /** 沒排日期: the newest first. */
  readonly undated: readonly Task[];
  /** 已完成: done and cancelled ones, the last finished first. */
  readonly finished: readonly Task[];
};

/** When a task was made: its first change. */
const madeAt = (task: Task): number => Date.parse(task.changes[0]?.at ?? "");

/** When a task last became what it is now, open, done or cancelled. */
export const statusSince = (task: Task): Date =>
  new Date(
    (task.changes.findLast(({ set }) => set.status === task.status) ?? task.changes[0])?.at ?? "",
  );

/** The group an open task is in, by its day alone. */
export const dayGroupOf = ({ day }: Pick<Task, "day">, today: Day): "today" | "later" | "undated" =>
  day === null ? "undated" : day <= today ? "today" : "later";

/** By day, and those of one day in the order they were made. */
export const compareByDay = (a: Task, b: Task): number => {
  const [day, other] = [a.day ?? "", b.day ?? ""];
  return day < other ? -1 : day > other ? 1 : madeAt(a) - madeAt(b);
};

export const compareNewestFirst = (a: Task, b: Task): number => madeAt(b) - madeAt(a);

const compareLastFinished = (a: Task, b: Task): number =>
  statusSince(b).getTime() - statusSince(a).getTime();

/** The tasks of `file` in their groups, `today` being the local day; deleted ones are in none. */
export const groupTasks = (file: TasksFile, today: Day): TaskGroups => {
  const kept = file.tasks.filter(({ deleted }) => !deleted);
  const open = Object.groupBy(
    kept.filter(({ status }) => status === "open"),
    (task) => dayGroupOf(task, today),
  );
  return {
    today: (open.today ?? []).toSorted(compareByDay),
    later: (open.later ?? []).toSorted(compareByDay),
    // Turned round first: of two made at one moment, the later one in the file is the newer.
    undated: (open.undated ?? []).toReversed().toSorted(compareNewestFirst),
    finished: kept.filter(({ status }) => status !== "open").toSorted(compareLastFinished),
  };
};

/** The number beside a group: how many of its tasks are still to do. */
export const openCount = (tasks: readonly Task[]): number =>
  tasks.filter(({ status }) => status === "open").length;
