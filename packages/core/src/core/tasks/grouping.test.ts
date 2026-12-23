import { expect, test } from "vitest";
import { groupTasks, openCount } from "./grouping.ts";
import { addTask, changeTask, emptyTasksFile, type TaskEdit, type TasksFile } from "./task.ts";

/** A file made of these tasks, a minute apart, each changed later as asked. */
const fileOf = (
  tasks: readonly (readonly [title: string, day: string | null, edits?: readonly TaskEdit[]])[],
): TasksFile => {
  let minutes = 0;
  const stamp = () => {
    minutes += 1;
    return { at: new Date(Date.UTC(2026, 11, 1, 0, minutes)), changeId: `c-${minutes}` };
  };
  const added = tasks.reduce(
    (file, [title, day]) => addTask(file, { id: title, title, day }, stamp()),
    emptyTasksFile,
  );
  return tasks.reduce(
    (file, [title, , edits = []]) =>
      edits.reduce((last, edit) => changeTask(last, title, edit, stamp()), file),
    added,
  );
};

const titles = (file: TasksFile, today = "2026-12-23", inPlace?: ReadonlySet<string>) => {
  const { today: now, later, undated, finished } = groupTasks(file, today, inPlace);
  const of = (tasks: typeof now) => tasks.map(({ title }) => title);
  return { today: of(now), later: of(later), undated: of(undated), finished: of(finished) };
};

test("open tasks go by their day: today or before first, later ones, then those with none", () => {
  const file = fileOf([
    ["今天乙", "2026-12-23"],
    ["明天", "2026-12-24"],
    ["過期", "2026-12-21"],
    ["沒日期舊", null],
    ["今天甲", "2026-12-23"],
    ["明年", "2027-01-05"],
    ["下週", "2026-12-28"],
    ["去年", "2025-12-31"],
    ["沒日期新", null],
  ]);
  expect(titles(file)).toEqual({
    today: ["去年", "過期", "今天乙", "今天甲"],
    later: ["明天", "下週", "明年"],
    undated: ["沒日期新", "沒日期舊"],
    finished: [],
  });
});

test("done and cancelled tasks are the finished ones, the last finished first; deleted ones are nowhere", () => {
  const file = fileOf([
    ["先取消", "2026-12-23", [{ status: "cancelled" }]],
    ["後完成", null, [{ status: "done" }]],
    ["刪除", null, [{ deleted: true }]],
    // Moved after it was done: that does not make it done later.
    ["最先完成", null, []],
    ["又打開", null, [{ status: "done" }, { status: "open" }]],
  ]);
  const early = changeTask(
    file,
    "最先完成",
    { status: "done" },
    {
      at: new Date(Date.UTC(2026, 11, 1, 0, 5, 30)),
      changeId: "c-early",
    },
  );
  const moved = changeTask(
    early,
    "最先完成",
    { day: "2026-12-30" },
    {
      at: new Date(Date.UTC(2026, 11, 9)),
      changeId: "c-moved",
    },
  );
  expect(titles(moved)).toEqual({
    today: [],
    later: [],
    undated: ["又打開"],
    finished: ["後完成", "先取消", "最先完成"],
  });
});

test("a group's number counts only what is still open", () => {
  const { tasks } = fileOf([
    ["甲", null],
    ["乙", null, [{ status: "done" }]],
    ["丙", null, [{ status: "cancelled" }]],
  ]);
  expect(openCount(tasks)).toBe(1);
});

test("a finished task kept in place is in the group of its day, where it would be open, and not among the finished", () => {
  const file = fileOf([
    ["甲", "2026-12-23"],
    ["乙", "2026-12-23", [{ status: "done" }]],
    ["丙", "2026-12-23"],
    // Moved once it was finished: it goes with its day.
    ["改期", null, [{ status: "cancelled" }, { day: "2026-12-28" }]],
    ["刪除", null, [{ status: "done" }, { deleted: true }]],
    ["早就完成", null, [{ status: "done" }]],
  ]);
  expect(titles(file, "2026-12-23", new Set(["乙", "改期", "刪除"]))).toEqual({
    today: ["甲", "乙", "丙"],
    later: ["改期"],
    undated: [],
    finished: ["早就完成"],
  });
});
