// For the property tests of the tasks file: any file at all, and what two of them have in common.
import * as fc from "fast-check";
import { isRecord } from "../../lib/record/index.ts";
import { panic } from "../../lib/result/index.ts";
import { parseTasksFile } from "./tasks-file.ts";

/** Fields the format does not know, at a level that knows `known`. */
const unknownFields = (...known: readonly string[]) =>
  fc.dictionary(
    fc
      .oneof(fc.string(), fc.constantFrom("note", "priority", "__proto__", "toString"))
      .filter((name) => !known.includes(name)),
    fc.jsonValue(),
    { maxKeys: 3 },
  );

const status = fc.constantFrom("open", "done", "cancelled");
const day = fc.option(fc.constantFrom("2026-12-23", "2026-12-28", "2027-02-01"), { nil: null });
const at = fc
  .date({ min: new Date(2026, 0, 1), max: new Date(2027, 0, 1), noInvalidDate: true })
  .map((date) => date.toISOString());

const setFields = ["title", "status", "day", "deleted"] as const;
const change = fc
  .tuple(
    unknownFields("id", "at", "set"),
    unknownFields(...setFields),
    fc.record(
      { title: fc.string(), status, day, deleted: fc.boolean() },
      { requiredKeys: ["title"] },
    ),
    at,
  )
  .map(([more, moreSet, set, time]) => ({ ...more, at: time, set: { ...moreSet, ...set } }));

const task = fc
  .tuple(
    unknownFields("id", "changes", ...setFields),
    fc.array(change, { minLength: 1, maxLength: 4 }),
  )
  .map(([more, changes]) => ({
    ...more,
    changes: changes.map((one, index) => ({ ...one, id: `c-${index}` })),
  }));

/** Any tasks file, as its JSON holds it: its tasks `t-0` and on, the changes of each `c-0` and on. */
export const anyTasksFile = fc
  .tuple(unknownFields("version", "tasks"), fc.array(task, { maxLength: 4 }))
  .map(([more, tasks]) => ({
    ...more,
    version: 1,
    tasks: tasks.map((one, index) => ({ ...one, id: `t-${index}` })),
  }));

export const read = (text: string) => {
  const parsed = parseTasksFile(text);
  return parsed._tag === "Ok" ? parsed.value : panic("the file is not read");
};

export const asRecord = (value: unknown) => (isRecord(value) ? value : panic("not an object"));
export const asList = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : panic("not a list");

/** What the file's JSON holds, but the values worked out from the changes, the changes by ID. */
export const comparable = (text: string): unknown => {
  const { tasks, ...file } = asRecord(JSON.parse(text));
  return {
    ...file,
    tasks: asList(tasks).map((one) => {
      const { title: _t, status: _s, day: _d, deleted: _x, changes, ...rest } = asRecord(one);
      return {
        ...rest,
        changes: new Map(asList(changes).map((made) => [asRecord(made)["id"], made])),
      };
    }),
  };
};
