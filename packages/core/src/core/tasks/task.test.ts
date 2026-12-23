import { describe, expect, test } from "vitest";
import { panic } from "../../lib/result/index.ts";
import {
  addTask,
  changeTask,
  cleanTitle,
  emptyTasksFile,
  reapplyTasks,
  type TasksFile,
} from "./task.ts";
import { parseTasksFile, writeTasksFile } from "./tasks-file.ts";

const at = (time: string) => new Date(`2026-12-23T${time}:00.000Z`);
const hotel = (): TasksFile =>
  addTask(
    emptyTasksFile,
    { id: "t-1", title: "訂旅館", day: null },
    { at: at("09:00"), changeId: "c-1" },
  );

test("a new task's values are its first change", () => {
  expect(hotel().tasks).toMatchObject([
    {
      id: "t-1",
      title: "訂旅館",
      status: "open",
      day: null,
      deleted: false,
      changes: [
        {
          id: "c-1",
          at: "2026-12-23T09:00:00.000Z",
          set: { title: "訂旅館", status: "open", day: null },
        },
      ],
    },
  ]);
});

describe("changing a task", () => {
  test("adds one change holding only what is different", () => {
    const changed = changeTask(
      hotel(),
      "t-1",
      { title: "訂旅館", day: "2026-12-28", status: "done" },
      { at: at("10:00"), changeId: "c-2" },
    );
    expect(changed.tasks[0]).toMatchObject({ title: "訂旅館", day: "2026-12-28", status: "done" });
    expect(changed.tasks[0]?.changes.map(({ set }) => set)).toEqual([
      { title: "訂旅館", status: "open", day: null },
      { day: "2026-12-28", status: "done" },
    ]);
  });

  test("adds none when no value is different", () => {
    const file = hotel();
    expect(
      changeTask(
        file,
        "t-1",
        { title: "訂旅館", deleted: false },
        { at: at("10:00"), changeId: "c-2" },
      ),
    ).toBe(file);
  });

  test("a clock behind still makes the change the last one", () => {
    const changed = changeTask(
      hotel(),
      "t-1",
      { title: "訂民宿" },
      { at: at("08:00"), changeId: "c-0" },
    );
    expect(changed.tasks[0]).toMatchObject({
      title: "訂民宿",
      changes: [{ id: "c-1" }, { id: "c-0", at: "2026-12-23T09:00:00.001Z" }],
    });
  });

  test.each(["9999-12-31T23:59:59.999Z", "9999-12-31T23:59:59.999-12:00"])(
    "after a change at %s, the last a file can hold, the file still reads, and the edit counts",
    (last) => {
      const text = writeTasksFile(hotel()).replace("2026-12-23T09:00:00.000Z", last);
      expect(text).toContain(last);
      const edit = (from: string, title: string) => {
        const parsed = parseTasksFile(from);
        if (parsed._tag === "Err") return panic("does not read", parsed.error);
        // The ID sorts before the one the task has.
        const stamp = { at: at("10:00"), changeId: `a-${title}` };
        return writeTasksFile(changeTask(parsed.value, "t-1", { title }, stamp));
      };
      const parsed = parseTasksFile(edit(edit(text, "訂民宿"), "訂青年旅館"));
      expect(parsed._tag === "Ok" && parsed.value.tasks[0]).toMatchObject({
        title: "訂青年旅館",
        changes: [{}, {}, {}],
      });
    },
  );

  test("deleting and bringing back are changes too", () => {
    const deleted = changeTask(
      hotel(),
      "t-1",
      { deleted: true },
      { at: at("10:00"), changeId: "c-2" },
    );
    expect(deleted.tasks[0]?.deleted).toBe(true);
    const back = changeTask(
      deleted,
      "t-1",
      { deleted: false },
      { at: at("10:01"), changeId: "c-3" },
    );
    expect(back.tasks[0]).toMatchObject({ deleted: false, title: "訂旅館" });
    expect(back.tasks[0]?.changes).toHaveLength(3);
  });
});

describe("putting this device's tasks into the file as it is now", () => {
  const here = changeTask(
    hotel(),
    "t-1",
    { day: "2026-12-28" },
    { at: at("10:00"), changeId: "c-here" },
  );

  test("a task in both has the changes of both", () => {
    const there = changeTask(
      hotel(),
      "t-1",
      { title: "訂民宿" },
      { at: at("11:00"), changeId: "c-there" },
    );
    const [task] = reapplyTasks(there, here.tasks).tasks;
    expect(task).toMatchObject({ title: "訂民宿", day: "2026-12-28" });
    expect(task?.changes.map(({ id }) => id)).toEqual(["c-1", "c-here", "c-there"]);
  });

  test("one only here is added, one only there stays", () => {
    const there = addTask(
      emptyTasksFile,
      { id: "t-2", title: "買票", day: null },
      { at: at("08:00"), changeId: "c-9" },
    );
    expect(reapplyTasks(there, here.tasks).tasks.map(({ title }) => title)).toEqual([
      "買票",
      "訂旅館",
    ]);
  });
});

test("a title is kept without the space around it, and a blank one is none", () => {
  expect(cleanTitle("  訂 旅館 　")).toBe("訂 旅館");
  expect(cleanTitle(" 　\t")).toBeUndefined();
});
