import { panic } from "../../lib/result/index.ts";
import type { Day } from "./days.ts";

export type TaskStatus = "open" | "done" | "cancelled";

/** What a task is now: what its changes, one after another, come to. */
export type TaskValues = {
  readonly title: string;
  readonly status: TaskStatus;
  /** The day it is on; null while it is on none. */
  readonly day: Day | null;
  /** A deleted task stays in the file, and is shown nowhere. */
  readonly deleted: boolean;
};

/** The values an edit gives a task. */
export type TaskEdit = Partial<TaskValues>;

/** Fields of the file this version does not know: kept as they are, and written back. */
export type UnknownFields = Readonly<Record<string, unknown>>;

/** One change made to a task, kept for good (任務歷程, GLOSSARY.md). */
export type TaskChange = {
  /** Random, one of its kind in the whole vault. */
  readonly id: string;
  /** When, in ISO 8601. */
  readonly at: string;
  readonly set: TaskEdit;
  readonly unknown: UnknownFields;
  readonly unknownInSet: UnknownFields;
};

/**
 * A task in the task store. Its changes are what it is; the values beside
 * them are only worked out from them (`taskOf`), never set by themselves.
 */
export type Task = TaskValues & {
  /** Random, one of its kind in the whole vault. */
  readonly id: string;
  /** In order (`compareChanges`); the first one made the task. */
  readonly changes: readonly TaskChange[];
  readonly unknown: UnknownFields;
};

/** What a tasks file holds, in the shape of the current version. */
export type TasksFile = {
  readonly tasks: readonly Task[];
  readonly unknown: UnknownFields;
};

/** A vault with no tasks yet, or no tasks file. */
export const emptyTasksFile: TasksFile = { tasks: [], unknown: {} };

/** When a change is made and the ID it gets: both come from outside. */
export type ChangeStamp = { readonly at: Date; readonly changeId: string };

/** The order changes apply in: by time, then by ID, so every device has the same one. */
export const compareChanges = (a: TaskChange, b: TaskChange): number =>
  Date.parse(a.at) - Date.parse(b.at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The task `changes` make, in any order; undefined when none of them gave it
 * a title, as only the changes of a task that was never added would.
 */
export const taskOf = (
  id: string,
  changes: readonly TaskChange[],
  unknown: UnknownFields,
): Task | undefined => {
  const inOrder = changes.toSorted(compareChanges);
  const none: TaskEdit = {};
  const edits = inOrder.reduce((last, { set }) => ({ ...last, ...set }), none);
  const { title, status = "open", day = null, deleted = false } = edits;
  if (title === undefined) return undefined;
  return { id, title, status, day, deleted, changes: inOrder, unknown };
};

/** `task` with `changes` too; one it has already is not added again. */
const withChanges = (task: Task, changes: readonly TaskChange[]): Task => {
  const known = new Set(task.changes.map(({ id }) => id));
  const added = changes.filter(({ id }) => !known.has(id));
  if (added.length === 0) return task;
  return (
    taskOf(task.id, [...task.changes, ...added], task.unknown) ??
    panic("a task lost its title when a change was added")
  );
};

/** `title` as a task keeps it, with no space around it; undefined when it is blank. */
export const cleanTitle = (title: string): string | undefined => title.trim() || undefined;

/** `file` with a new, open task at its end. */
export const addTask = (
  file: TasksFile,
  { id, title, day }: { readonly id: string; readonly title: string; readonly day: Day | null },
  { at, changeId }: ChangeStamp,
): TasksFile => {
  const set: TaskEdit = { title, status: "open", day };
  const created = { id: changeId, at: at.toISOString(), set, unknown: {}, unknownInSet: {} };
  const task = taskOf(id, [created], {}) ?? panic("a new task has no title");
  return { ...file, tasks: [...file.tasks, task] };
};

/** What of `edit` is different from what `task` is now. */
const differenceFrom = (task: Task, { title, status, day, deleted }: TaskEdit): TaskEdit => ({
  ...(title === undefined || title === task.title ? {} : { title }),
  ...(status === undefined || status === task.status ? {} : { status }),
  ...(day === undefined || day === task.day ? {} : { day }),
  ...(deleted === undefined || deleted === task.deleted ? {} : { deleted }),
});

/** The last time a tasks file can hold: a year has four digits there. */
const LAST_TIME = Date.parse("9999-12-31T23:59:59.999Z");

/**
 * The time and ID that make a change the last one, after `last` (see
 * `compareChanges`): made at `at`, or just after `last` when the clock is
 * behind, or, when no later time can be written, at the same one with an ID
 * that sorts after.
 */
const stampAfter = (last: TaskChange, { at, changeId }: ChangeStamp) => {
  const next = Date.parse(last.at) + 1;
  return next > LAST_TIME
    ? { id: `${last.id}${changeId}`, at: last.at }
    : {
        id: changeId,
        at: new Date(Math.max(Math.min(at.getTime(), LAST_TIME), next)).toISOString(),
      };
};

/**
 * `file` with the task `id` edited: the one way to change a title, a
 * status or a day, to delete a task and to bring it back. It adds one
 * change with the values that are different, later than any the task has
 * even when the clock is behind; with none different, `file` itself.
 */
export const changeTask = (
  file: TasksFile,
  id: string,
  edit: TaskEdit,
  stamp: ChangeStamp,
): TasksFile => {
  const task = file.tasks.find((one) => one.id === id);
  if (task === undefined) return file;
  const set = differenceFrom(task, edit);
  if (Object.keys(set).length === 0) return file;
  const last = task.changes.at(-1) ?? panic("a task has no changes");
  const change = { ...stampAfter(last, stamp), set, unknown: {}, unknownInSet: {} };
  const changed = withChanges(task, [change]);
  return { ...file, tasks: file.tasks.map((one) => (one === task ? changed : one)) };
};

/**
 * `file` with `tasks`, as this device has them, put into it: for when the
 * file was changed by something else while their changes were not written.
 * A task that is there gets the changes it lacks; one that is not is added.
 */
export const reapplyTasks = (file: TasksFile, tasks: readonly Task[]): TasksFile => {
  const here = new Map(tasks.map((task) => [task.id, task]));
  const there = new Set(file.tasks.map(({ id }) => id));
  return {
    ...file,
    tasks: [
      ...file.tasks.map((task) => withChanges(task, here.get(task.id)?.changes ?? [])),
      ...tasks.filter(({ id }) => !there.has(id)),
    ],
  };
};
