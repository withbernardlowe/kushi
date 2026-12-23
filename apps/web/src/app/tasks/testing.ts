import { taskStorePath } from "@kushi/core/core/tasks/index.ts";
import type { MemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { isRecord } from "@kushi/core/lib/record/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { textsOf } from "../testing.tsx";

/** A task as the tasks file holds it, read without the core's own reading, so tests see the file itself. */
export type StoredTask = {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly day: string | null;
  readonly changes: readonly {
    readonly id: string;
    readonly at: string;
    readonly set: Readonly<Record<string, unknown>>;
  }[];
};
export type StoredFile = {
  readonly version: number;
  readonly tasks: readonly StoredTask[];
  readonly [field: string]: unknown;
};

const isStoredFile = (value: unknown): value is StoredFile =>
  isRecord(value) && Array.isArray(value["tasks"]);

/** What the text of a tasks file holds; it fails when there is none. */
export const storedIn = (text: string | undefined): StoredFile => {
  const file: unknown = JSON.parse(text ?? panic("there is no tasks file"));
  return isStoredFile(file) ? file : panic("not a tasks file");
};

/** The tasks file of `vault` now. */
export const storedFile = (vault: MemoryVault): StoredFile => storedIn(vault.textOf(taskStorePath));

let made = 0;

/** A task for a tasks file, made at `at` by one change with these values. */
export const storedTask = (
  title: string,
  values: { readonly status?: string; readonly day?: string; readonly deleted?: boolean } = {},
  at = "2026-12-20T01:00:00.000Z",
): StoredTask => {
  made += 1;
  const set = { title, status: "open", day: null, ...values };
  return { id: `t-${made}`, ...set, changes: [{ id: `c-${made}`, at, set }] };
};

/** The text of a tasks file with these tasks. */
export const tasksFileText = (
  tasks: readonly StoredTask[],
  more: Readonly<Record<string, unknown>> = {},
): string => JSON.stringify({ version: 1, tasks, ...more });

/** The titles on the task page, in its order. */
export const taskTitles = () => textsOf(".task-title");

/** Each group of tasks by day on the task page: its name, its number, and its rows' titles and dates. */
export const taskGroups = () =>
  Array.from(document.querySelectorAll(".task-group:not(.finished-tasks)"), (group) => [
    group.querySelector(".task-group-name")?.textContent,
    group.querySelector(".task-group-count")?.textContent,
    Array.from(group.querySelectorAll(".task-row"), (row) =>
      [".task-title", ".task-date"].map((part) => row.querySelector(part)?.textContent ?? ""),
    ),
  ]);

/** The rows of 已完成 as they show, each its title and when it was finished; empty while it is closed. */
export const finishedTasks = () =>
  Array.from(document.querySelectorAll(".finished-tasks .task-row"), (row) =>
    [".task-title", ".task-finished-day"].map((part) => row.querySelector(part)?.textContent ?? ""),
  );
