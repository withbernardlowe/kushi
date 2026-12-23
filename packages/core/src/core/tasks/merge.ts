import { gen, panic, type Result } from "../../lib/result/index.ts";
import {
  compareChanges,
  type Task,
  type TaskChange,
  taskOf,
  type TasksFile,
  type UnknownFields,
} from "./task.ts";
import { taskStorePath } from "./task-store-path.ts";
import { type ParseTasksError, parseTasksFile, writeTasksFile } from "./tasks-file.ts";

/**
 * Of two values said of the same thing, the same one whichever comes first:
 * nothing tells which is newer. Kushi never makes two of a change it knows;
 * a field it does not know may have been changed by a newer one.
 */
const eitherOf = <T>(a: T, b: T): T => (JSON.stringify(a) < JSON.stringify(b) ? b : a);

/** The fields of both, always in the same order. */
const mergeUnknown = (a: UnknownFields, b: UnknownFields): UnknownFields => {
  const others = new Map(Object.entries(b));
  const fields = Object.entries(a).map(([name, value]): [string, unknown] => [
    name,
    others.has(name) ? eitherOf(value, others.get(name)) : value,
  ]);
  const have = new Map([...others, ...fields]);
  return Object.fromEntries([...have].toSorted(([one], [other]) => (one < other ? -1 : 1)));
};

/** Each of `a` and `b`, those with the same ID made one; `merge` is given one that is alone twice. */
const mergeById = <T extends { readonly id: string }>(
  a: readonly T[],
  b: readonly T[],
  merge: (one: T, other: T) => T,
): T[] => {
  const others = new Map(b.map((item) => [item.id, item]));
  const ids = new Set(a.map(({ id }) => id));
  return [
    ...a.map((item) => merge(item, others.get(item.id) ?? item)),
    ...b.filter(({ id }) => !ids.has(id)).map((item) => merge(item, item)),
  ];
};

const mergeChange = (a: TaskChange, b: TaskChange): TaskChange => {
  const { at, set } = eitherOf({ at: a.at, set: a.set }, { at: b.at, set: b.set });
  return {
    id: a.id,
    at,
    set,
    unknown: mergeUnknown(a.unknown, b.unknown),
    unknownInSet: mergeUnknown(a.unknownInSet, b.unknownInSet),
  };
};

const mergeTask = (a: Task, b: Task): Task =>
  taskOf(a.id, mergeById(a.changes, b.changes, mergeChange), mergeUnknown(a.unknown, b.unknown)) ??
  panic("a task lost its title in a merge");

/** The order tasks were made in, the same on every device. */
const compareMade = (a: Task, b: Task): number => {
  const [first, other] = [a.changes[0], b.changes[0]];
  if (first === undefined || other === undefined) return panic("a task has no changes");
  return compareChanges(first, other) || (a.id < b.id ? -1 : 1);
};

/**
 * What two tasks files come to: every task and every change of both (the
 * changes by ID), the values worked out from them again. No older version
 * they share is needed, and any number of files gives the same result
 * merged in any order, any number of times.
 */
export const mergeTasks = (a: TasksFile, b: TasksFile): TasksFile => ({
  tasks: mergeById(a.tasks, b.tasks, mergeTask).toSorted(compareMade),
  unknown: mergeUnknown(a.unknown, b.unknown),
});

/**
 * Merges the text of a file changed in two places: `theirs`, where the
 * result is to be written (the server, the folder), and `ours`. It is
 * `theirs` itself when ours has nothing more, so nothing needs writing
 * (two devices would otherwise go on writing for each other), and `ours`
 * itself when theirs has nothing more. An error when either cannot be
 * merged: both are then kept, ours in a conflict copy (衝突副本).
 */
export type Merger = (theirs: string, ours: string) => Result<string, ParseTasksError>;

const mergeTasksTexts: Merger = (theirs, ours) =>
  gen(function* () {
    const there = yield* parseTasksFile(theirs);
    const here = yield* parseTasksFile(ours);
    const merged = writeTasksFile(mergeTasks(there, here));
    // Merged with itself, a file is as a merge writes it.
    const alone = (file: TasksFile) => writeTasksFile(mergeTasks(file, file));
    if (merged === alone(there)) return theirs;
    if (merged === alone(here)) return ours;
    return merged;
  });

/**
 * How the file at `path` is merged when it was changed in two places;
 * undefined for the files, every one but the tasks file, whose two versions
 * are both kept instead.
 */
export const mergerFor = (path: string): Merger | undefined =>
  path === taskStorePath ? mergeTasksTexts : undefined;
