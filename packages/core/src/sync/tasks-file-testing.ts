// The tasks file (任務庫) on either side of a sync, for the tests of what
// happens when both sides changed it.
import {
  addTask,
  changeTask,
  emptyTasksFile,
  parseTasksFile,
  type TaskEdit,
  type TasksFile,
  taskStorePath,
  writeTasksFile,
} from "../core/tasks/index.ts";
import { notePath } from "../core/vault/vault-contract.ts";
import { panic } from "../lib/result/index.ts";
import { decodeUtf8, encodeUtf8 } from "../lib/utf8/index.ts";
import type { LocalFolder } from "./local-folder.ts";
import type { ServerVault } from "./protocol.ts";
import { unwrap } from "./single-file-testing.ts";

export const TASKS = notePath(taskStorePath);

/** An edit of a tasks file: a task added (`title` and no such task yet), or one changed. */
export type TasksEdit = {
  readonly task: string;
  readonly changeId: string;
  readonly set: TaskEdit;
  /** Minutes after the first task was made. */
  readonly minute: number;
};

const parsed = (text: string): TasksFile => unwrap(parseTasksFile(text));

/** `text` (undefined: no file yet) once edited; what it adds is one change. */
export const edited = (text: string | undefined, edit: TasksEdit): string => {
  const file = text === undefined ? emptyTasksFile : parsed(text);
  const stamp = {
    at: new Date(Date.UTC(2026, 11, 23, 9, edit.minute)),
    changeId: edit.changeId,
  };
  const known = file.tasks.some(({ id }) => id === edit.task);
  return writeTasksFile(
    known
      ? changeTask(file, edit.task, edit.set, stamp)
      : addTask(
          file,
          { id: edit.task, title: edit.set.title ?? edit.task, day: edit.set.day ?? null },
          stamp,
        ),
  );
};

/** The title and day of each task in `text`, in order. */
export const tasksIn = (text: string | undefined): readonly string[] =>
  text === undefined
    ? []
    : parsed(text).tasks.map(({ title, day }) => (day === null ? title : `${title} ${day}`));

/** The ID of every change in `text`, sorted. */
export const changesIn = (text: string | undefined): readonly string[] =>
  text === undefined
    ? []
    : parsed(text)
        .tasks.flatMap(({ changes }) => changes.map(({ id }) => id))
        .toSorted();

const textOf = (bytes: Uint8Array): string => unwrap(decodeUtf8(bytes));

/** The tasks file in the folder; undefined when there is none. */
export const tasksHere = async (local: LocalFolder): Promise<string | undefined> => {
  const read = await local.read(TASKS);
  return read._tag === "Ok" ? textOf(read.value) : undefined;
};

/** The tasks file on the server; undefined when there is none. */
export const tasksThere = async (remote: ServerVault): Promise<string | undefined> => {
  const read = await remote.read(TASKS);
  return read._tag === "Ok" ? textOf(read.value.content) : undefined;
};

/** Edits the tasks file in the folder, as Kushi does there in local mode. */
export const editHere = async (
  local: LocalFolder & { readonly hashOf: (path: typeof TASKS) => string | undefined },
  edit: TasksEdit,
): Promise<void> => {
  const text = edited(await tasksHere(local), edit);
  unwrap(await local.write(TASKS, encodeUtf8(text), local.hashOf(TASKS)));
};

/** Edits the tasks file on the server, as another device does. */
export const editThere = async (remote: ServerVault, edit: TasksEdit): Promise<void> => {
  const there = await remote.read(TASKS);
  if (there._tag === "Err" && there.error._tag !== "FileNotFound") {
    return panic("the server cannot be read", there.error);
  }
  const text = encodeUtf8(
    edited(there._tag === "Ok" ? textOf(there.value.content) : undefined, edit),
  );
  unwrap(
    there._tag === "Ok"
      ? await remote.write(TASKS, text, there.value.version)
      : await remote.create(TASKS, text),
  );
  return undefined;
};
