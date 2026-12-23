import { isRecord } from "../../lib/record/index.ts";
import { err, fail, gen, mapError, ok, type Result, tryCatch } from "../../lib/result/index.ts";
import { type Day, isDay } from "./days.ts";
import {
  type Task,
  type TaskChange,
  type TaskEdit,
  taskOf,
  type TasksFile,
  type TaskStatus,
} from "./task.ts";
import { type RawTasksFile, upgrade, upgradeSteps } from "./upgrades.ts";

/** The version this Kushi writes: raised only by a change an older Kushi could not live with. */
export const CURRENT_VERSION = upgradeSteps.length + 1;

/**
 * The file was written by a newer Kushi: it may be looked at, never changed.
 * `file` is what this Kushi makes of it, only to be shown; undefined when it
 * cannot make anything of it.
 */
export class NewerTasksFile {
  readonly _tag = "NewerTasksFile";
  constructor(
    readonly version: number,
    readonly file: TasksFile | undefined,
  ) {}
}

/** The file cannot be read as tasks: not JSON, or `where` (`tasks[2].id`, "" for the whole) is not what it should be. */
export class UnreadableTasksFile {
  readonly _tag = "UnreadableTasksFile";
  constructor(
    readonly problem:
      | { readonly _tag: "NotJson" }
      | { readonly _tag: "Malformed"; readonly where: string },
  ) {}
}

export type ParseTasksError = NewerTasksFile | UnreadableTasksFile;

const malformed = (where: string) => new UnreadableTasksFile({ _tag: "Malformed", where });

/** A date and time in ISO 8601 with its time zone, so it means the same moment everywhere. */
const isMoment = (text: string): boolean =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(text) &&
  !Number.isNaN(Date.parse(text));

const isStatus = (value: unknown): value is TaskStatus =>
  value === "open" || value === "done" || value === "cancelled";
const isTitle = (value: unknown): value is string => typeof value === "string";
const isDayOrNone = (value: unknown): value is Day | null =>
  value === null || (typeof value === "string" && isDay(value));
const isDeleted = (value: unknown): value is boolean => typeof value === "boolean";

/** `value` when it is there and as it should be; undefined when it is not there. */
const optional = <T>(
  value: unknown,
  is: (given: unknown) => given is T,
  where: string,
): Result<T | undefined, UnreadableTasksFile> =>
  value === undefined || is(value) ? ok(value) : err(malformed(where));

const record = (
  value: unknown,
  where: string,
): Result<Record<string, unknown>, UnreadableTasksFile> =>
  isRecord(value) ? ok(value) : err(malformed(where));

/** An ID not used before among `taken`, which it joins. */
const newId = (value: unknown, taken: Set<string>, where: string) => {
  if (typeof value !== "string" || value === "" || taken.has(value)) return err(malformed(where));
  taken.add(value);
  return ok(value);
};

/** Each of the list at `where`, parsed with where it is; stops at the first that is not right. */
const each = <T>(
  value: unknown,
  where: string,
  parse: (item: unknown, at: string) => Result<T, UnreadableTasksFile>,
): Result<readonly T[], UnreadableTasksFile> =>
  gen(function* () {
    if (!Array.isArray(value)) return yield* fail(malformed(where));
    const items: readonly unknown[] = value;
    const parsed: T[] = [];
    for (const [index, item] of items.entries()) {
      parsed.push(yield* parse(item, `${where}[${index}]`));
    }
    return parsed;
  });

const parseSet = (value: unknown, where: string) =>
  gen(function* () {
    const raw = yield* record(value, where);
    const {
      title: rawTitle,
      status: rawStatus,
      day: rawDay,
      deleted: rawDeleted,
      ...unknown
    } = raw;
    const title = yield* optional(rawTitle, isTitle, `${where}.title`);
    const status = yield* optional(rawStatus, isStatus, `${where}.status`);
    const day = yield* optional(rawDay, isDayOrNone, `${where}.day`);
    const deleted = yield* optional(rawDeleted, isDeleted, `${where}.deleted`);
    const set: TaskEdit = {
      ...(title === undefined ? {} : { title }),
      ...(status === undefined ? {} : { status }),
      ...(day === undefined ? {} : { day }),
      ...(deleted === undefined ? {} : { deleted }),
    };
    return { set, unknown };
  });

const parseChange = (value: unknown, where: string, taken: Set<string>) =>
  gen(function* () {
    const { id: rawId, at, set: rawSet, ...unknown } = yield* record(value, where);
    const id = yield* newId(rawId, taken, `${where}.id`);
    if (typeof at !== "string" || !isMoment(at)) return yield* fail(malformed(`${where}.at`));
    const { set, unknown: unknownInSet } = yield* parseSet(rawSet, `${where}.set`);
    return { id, at, set, unknown, unknownInSet } satisfies TaskChange;
  });

const parseTask = (value: unknown, where: string, taken: Set<string>) =>
  gen(function* () {
    const raw = yield* record(value, where);
    // The values beside the changes are for other programs to read: worked out again, not read.
    const {
      id: rawId,
      changes: rawChanges,
      title: _title,
      status: _status,
      day: _day,
      deleted: _deleted,
      ...unknown
    } = raw;
    const id = yield* newId(rawId, taken, `${where}.id`);
    const changeIds = new Set<string>();
    const changes = yield* each(rawChanges, `${where}.changes`, (change, at) =>
      parseChange(change, at, changeIds),
    );
    return taskOf(id, changes, unknown) ?? (yield* fail(malformed(`${where}.changes`)));
  });

/** What `raw` holds, in the shape of the current version. */
const parseCurrent = (raw: RawTasksFile): Result<TasksFile, UnreadableTasksFile> =>
  gen(function* () {
    const { version: _version, tasks: rawTasks, ...unknown } = raw;
    const taskIds = new Set<string>();
    const tasks = yield* each(rawTasks, "tasks", (task, at) => parseTask(task, at, taskIds));
    return { tasks, unknown };
  });

/** What `text`, a tasks file's, holds, brought to the current version. */
export const parseTasksFile = (text: string): Result<TasksFile, ParseTasksError> =>
  gen(function* () {
    // Another app may have put a BOM in front, which JSON does not take.
    const json: unknown = yield* mapError(
      tryCatch(
        (): unknown => JSON.parse(text.replace(/^\uFEFF/, "")),
        () => undefined,
      ),
      () => new UnreadableTasksFile({ _tag: "NotJson" }),
    );
    const raw = yield* record(json, "");
    const { version } = raw;
    if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
      return yield* fail(malformed("version"));
    }
    if (version > CURRENT_VERSION) {
      const seen = parseCurrent(raw);
      const file = seen._tag === "Ok" ? seen.value : undefined;
      return yield* fail(new NewerTasksFile(version, file));
    }
    return yield* parseCurrent(upgrade(raw, version));
  });

const changeToWrite = ({ id, at, set, unknown, unknownInSet }: TaskChange) => ({
  id,
  at,
  set: { ...set, ...unknownInSet },
  ...unknown,
});

const taskToWrite = ({ id, title, status, day, deleted, changes, unknown }: Task) => ({
  id,
  title,
  status,
  day,
  // For other programs: they would show a deleted task otherwise.
  ...(deleted ? { deleted } : {}),
  changes: changes.map(changeToWrite),
  ...unknown,
});

/** The text of a tasks file holding `file`: a task to a line, so a diff shows which ones changed. */
export const writeTasksFile = (file: TasksFile): string => {
  const tasks = file.tasks.map((task) => `    ${JSON.stringify(taskToWrite(task))}`);
  const fields = [
    `"version": ${CURRENT_VERSION}`,
    tasks.length === 0 ? '"tasks": []' : `"tasks": [\n${tasks.join(",\n")}\n  ]`,
    ...Object.entries(file.unknown).map(
      ([name, value]) => `${JSON.stringify(name)}: ${JSON.stringify(value)}`,
    ),
  ];
  return `{\n${fields.map((field) => `  ${field}`).join(",\n")}\n}\n`;
};
