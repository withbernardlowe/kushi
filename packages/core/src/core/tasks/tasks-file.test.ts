import { describe, expect, test } from "vitest";
import { panic } from "../../lib/result/index.ts";
import { CURRENT_VERSION, parseTasksFile, writeTasksFile } from "./tasks-file.ts";
import { tasksFileExamples } from "./tasks-file-examples.ts";
import { upgrade } from "./upgrades.ts";

const read = (text: string) => {
  const parsed = parseTasksFile(text);
  return parsed._tag === "Ok" ? parsed.value : panic(`not read: ${parsed.error._tag}`);
};
const errorOf = (text: string) => {
  const parsed = parseTasksFile(text);
  return parsed._tag === "Err" ? parsed.error : undefined;
};
const fileOf = (task: Record<string, unknown>) => JSON.stringify({ version: 1, tasks: [task] });
const created = {
  id: "c-1",
  at: "2026-12-23T09:00:00.000Z",
  set: { title: "訂旅館", status: "open", day: null },
};

describe("the example of each version", () => {
  test("there is one for every version up to the current one", () => {
    expect(Object.keys(tasksFileExamples).map(Number)).toEqual(
      Array.from({ length: CURRENT_VERSION }, (_, index) => index + 1),
    );
  });

  test.each(Object.entries(tasksFileExamples))(
    "version %s is read as the tasks it holds",
    (_, text) => {
      expect(
        read(text).tasks.map(({ id, title, status, day, deleted }) => ({
          id,
          title,
          status,
          day,
          deleted,
        })),
      ).toEqual([
        { id: "t-hotel", title: "訂京都的旅館", status: "open", day: "2026-12-28", deleted: false },
        { id: "t-books", title: "還讀書會的書", status: "done", day: null, deleted: false },
        { id: "t-typo", title: "打錯的", status: "open", day: null, deleted: true },
      ]);
    },
  );

  test("the current version's is written back as it was, a task to a line", () => {
    const text = tasksFileExamples[CURRENT_VERSION] ?? panic("no example");
    expect(writeTasksFile(read(text))).toBe(text);
  });
});

test("a task's title, status and day come from its changes, whatever is beside them", () => {
  const file = read(
    fileOf({
      id: "t-1",
      title: "在外面改的",
      status: "done",
      day: "2020-01-01",
      changes: [{ id: "c-2", at: "2026-12-24T09:00:00.000Z", set: { day: "2026-12-28" } }, created],
    }),
  );
  expect(file.tasks[0]).toMatchObject({ title: "訂旅館", status: "open", day: "2026-12-28" });
  expect(JSON.parse(writeTasksFile(file))).toMatchObject({
    tasks: [
      { title: "訂旅館", status: "open", day: "2026-12-28", changes: [created, { id: "c-2" }] },
    ],
  });
});

test("a BOM another app put in front is no reason not to read it", () => {
  expect(read(`\uFEFF${tasksFileExamples[1]}`).tasks).toHaveLength(3);
});

describe("a file that cannot be used", () => {
  test("one of a newer version is told apart, whatever else it holds", () => {
    expect(errorOf('{"version":2,"tasks":"in some new shape"}')).toMatchObject({
      _tag: "NewerTasksFile",
      version: 2,
      file: undefined,
    });
  });

  test("what can still be made of a newer one is there to be shown", () => {
    const newer = (tasksFileExamples[1] ?? "").replace('"version": 1', '"version": 2');
    expect(errorOf(newer)).toMatchObject({
      _tag: "NewerTasksFile",
      file: { tasks: [{ title: "訂京都的旅館" }, { title: "還讀書會的書" }, { title: "打錯的" }] },
    });
  });

  test.each([
    ["nothing", ""],
    ["text cut short", '{"version":1,"tasks":['],
  ])("%s is not JSON", (_, text) => {
    expect(errorOf(text)).toMatchObject({
      _tag: "UnreadableTasksFile",
      problem: { _tag: "NotJson" },
    });
  });

  const task = (more: Record<string, unknown>) =>
    fileOf({ id: "t-1", changes: [created], ...more });
  test.each([
    ["a list", "[]", ""],
    ["no version", '{"tasks":[]}', "version"],
    ["a version that is no whole number", '{"version":0.5,"tasks":[]}', "version"],
    ["no tasks", '{"version":1}', "tasks"],
    ["a task with no ID", fileOf({ changes: [created] }), "tasks[0].id"],
    ["a task with no changes", fileOf({ id: "t-1" }), "tasks[0].changes"],
    [
      "a task no change gave a title",
      task({ changes: [{ ...created, set: {} }] }),
      "tasks[0].changes",
    ],
    [
      "a change with no time",
      task({ changes: [{ ...created, at: "昨天" }] }),
      "tasks[0].changes[0].at",
    ],
    [
      "a status it does not know",
      task({ changes: [created, { ...created, id: "c-2", set: { status: "waiting" } }] }),
      "tasks[0].changes[1].set.status",
    ],
    [
      "a day that is not in the calendar",
      task({ changes: [{ ...created, set: { ...created.set, day: "2026-02-30" } }] }),
      "tasks[0].changes[0].set.day",
    ],
    ["two changes with one ID", task({ changes: [created, created] }), "tasks[0].changes[1].id"],
    [
      "two tasks with one ID",
      JSON.stringify({
        version: 1,
        tasks: [
          { id: "t-1", changes: [created] },
          { id: "t-1", changes: [created] },
        ],
      }),
      "tasks[1].id",
    ],
  ])("%s: says where", (_, text, where) => {
    expect(errorOf(text)).toMatchObject({
      _tag: "UnreadableTasksFile",
      problem: { _tag: "Malformed", where },
    });
  });
});

describe("upgrading", () => {
  const steps = [
    (file: Record<string, unknown>) => ({ ...file, second: true }),
    (file: Record<string, unknown>) => ({ ...file, third: file["second"] }),
  ];

  test("goes one version at a time from the file's version to the last", () => {
    expect(upgrade({ kept: 1 }, 1, steps)).toEqual({ kept: 1, second: true, third: true });
    expect(upgrade({ kept: 1 }, 2, steps)).toEqual({ kept: 1, third: undefined });
    expect(upgrade({ kept: 1 }, 3, steps)).toEqual({ kept: 1 });
  });
});
