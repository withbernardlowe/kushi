import { describe, expect, test } from "vitest";
import { panic } from "../../lib/result/index.ts";
import { mergerFor } from "./merge.ts";
import { addTask, changeTask, emptyTasksFile, type TaskEdit, type TasksFile } from "./task.ts";
import { taskStorePath } from "./task-store-path.ts";
import { tasksFileExamples } from "./tasks-file-examples.ts";
import { writeTasksFile } from "./tasks-file.ts";
import { read } from "./tasks-file-testing.ts";

const at = (time: string) => new Date(`2026-12-23T${time}:00.000Z`);

const merger = mergerFor(taskStorePath) ?? panic("the tasks file is not one that can be merged");

/** The two merged either way round, which gives the same tasks. */
const merge = (a: TasksFile, b: TasksFile): TasksFile => {
  const [one, other] = [
    merger(writeTasksFile(a), writeTasksFile(b)),
    merger(writeTasksFile(b), writeTasksFile(a)),
  ];
  if (one._tag === "Err" || other._tag === "Err") return panic("not merged");
  expect(read(one.value)).toEqual(read(other.value));
  return read(one.value);
};

const add = (file: TasksFile, id: string, title: string, time: string) =>
  addTask(file, { id, title, day: null }, { at: at(time), changeId: `made-${id}` });
const edit = (file: TasksFile, id: string, set: TaskEdit, time: string, changeId = `at-${time}`) =>
  changeTask(file, id, set, { at: at(time), changeId });

const hotel = add(emptyTasksFile, "t-1", "訂旅館", "09:00");

test("only the tasks file can be merged", () => {
  expect(mergerFor("散步.md")).toBeUndefined();
  expect(mergerFor(".kushi/tasks（Kushi 衝突 12-10 09.05）.json")).toBeUndefined();
});

describe("two devices", () => {
  test("that each added a task have both, in the order they were made", () => {
    const merged = merge(add(hotel, "t-2", "買票", "11:00"), add(hotel, "t-3", "打包", "10:00"));
    expect(merged.tasks.map(({ title }) => title)).toEqual(["訂旅館", "打包", "買票"]);
  });

  test("that made the file at the same time have both tasks", () => {
    const other = add(emptyTasksFile, "t-2", "買票", "10:00");
    expect(merge(hotel, other).tasks.map(({ title }) => title)).toEqual(["訂旅館", "買票"]);
  });

  test("that changed different fields have both changes", () => {
    const [task] = merge(
      edit(hotel, "t-1", { day: "2026-12-28" }, "10:00"),
      edit(hotel, "t-1", { status: "done" }, "11:00"),
    ).tasks;
    expect(task).toMatchObject({ day: "2026-12-28", status: "done", title: "訂旅館" });
  });

  test("that changed the same field have the later one, the earlier kept among the changes", () => {
    const [task] = merge(
      edit(hotel, "t-1", { title: "訂民宿" }, "11:00"),
      edit(hotel, "t-1", { title: "訂青年旅館" }, "10:00"),
    ).tasks;
    expect(task?.title).toBe("訂民宿");
    expect(task?.changes.map(({ set }) => set.title)).toEqual(["訂旅館", "訂青年旅館", "訂民宿"]);
  });

  test("that changed it at the same moment have the change with the greater ID", () => {
    const [task] = merge(
      edit(hotel, "t-1", { title: "甲" }, "10:00", "c-2"),
      edit(hotel, "t-1", { title: "乙" }, "10:00", "c-1"),
    ).tasks;
    expect(task?.title).toBe("甲");
  });

  test("one of which deleted the task do not get it back from the other", () => {
    const deleted = edit(hotel, "t-1", { deleted: true }, "10:00");
    expect(merge(deleted, hotel).tasks[0]?.deleted).toBe(true);
    // Not even when it was changed there later.
    const changed = edit(hotel, "t-1", { title: "訂民宿" }, "11:00");
    expect(merge(deleted, changed).tasks[0]).toMatchObject({ deleted: true, title: "訂民宿" });
  });
});

test("a change made after a merge is the last one, however far behind the clock", () => {
  const merged = merge(hotel, edit(hotel, "t-1", { title: "別處改的" }, "15:00"));
  const changed = edit(merged, "t-1", { title: "這裡改的" }, "08:00", "c-0");
  expect(changed.tasks[0]).toMatchObject({ title: "這裡改的" });
  expect(changed.tasks[0]?.changes.at(-1)).toMatchObject({
    id: "c-0",
    at: "2026-12-23T15:00:00.001Z",
  });
  expect(merge(changed, merged).tasks[0]?.title).toBe("這裡改的");
});

describe("the text a merge gives", () => {
  // Written otherwise than Kushi does, as another program might.
  const reformatted = (file: TasksFile) =>
    JSON.stringify(JSON.parse(writeTasksFile(file)), null, 4);

  test("is theirs as it is when ours has nothing more, so there is nothing to write", () => {
    const theirs = reformatted(add(hotel, "t-2", "買票", "10:00"));
    expect(merger(theirs, writeTasksFile(hotel))).toMatchObject({ value: theirs });
    expect(merger(theirs, theirs)).toMatchObject({ value: theirs });
  });

  test("is ours as it is when theirs has nothing more, so there is nothing to take in", () => {
    const ours = reformatted(add(hotel, "t-2", "買票", "10:00"));
    expect(merger(writeTasksFile(hotel), ours)).toMatchObject({ value: ours });
  });
});

describe("a file that cannot be merged is refused, whichever side it is on", () => {
  const readable = tasksFileExamples[1] ?? panic("no example");
  test.each([
    ["not JSON", "壞了", "UnreadableTasksFile"],
    ["of another shape", '{"version":1,"tasks":[{"id":1}]}', "UnreadableTasksFile"],
    ["of a newer version", '{"version":2,"tasks":[]}', "NewerTasksFile"],
  ])("one that is %s", (_, text, why) => {
    expect(merger(text, readable)).toMatchObject({ _tag: "Err", error: { _tag: why } });
    expect(merger(readable, text)).toMatchObject({ _tag: "Err", error: { _tag: why } });
  });
});
