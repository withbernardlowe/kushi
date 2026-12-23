import * as fc from "fast-check";
import { expect, test } from "vitest";
import { mergeTasks } from "./merge.ts";
import type { TasksFile } from "./task.ts";
import { writeTasksFile } from "./tasks-file.ts";
import { anyTasksFile, asList, asRecord, comparable, read } from "./tasks-file-testing.ts";

const readAny = (file: unknown): TasksFile => read(JSON.stringify(file));

/**
 * Files that share the IDs of tasks and changes but agree on nothing else:
 * worse than any two devices make, as an ID stands for one change.
 */
const files = fc.tuple(
  anyTasksFile.map(readAny),
  anyTasksFile.map(readAny),
  anyTasksFile.map(readAny),
);

test("neither the order nor the grouping of merges, nor merging again, changes the result", () => {
  fc.assert(
    fc.property(files, ([a, b, c]) => {
      const merged = writeTasksFile(mergeTasks(a, mergeTasks(b, c)));
      expect(writeTasksFile(mergeTasks(mergeTasks(a, b), c))).toBe(merged);
      expect(writeTasksFile(mergeTasks(mergeTasks(c, a), b))).toBe(merged);
      expect(writeTasksFile(mergeTasks(mergeTasks(b, read(merged)), a))).toBe(merged);
      expect(writeTasksFile(mergeTasks(read(merged), read(merged)))).toBe(merged);
    }),
  );
});

/** The names of the fields at each level of `file`, by where they are. */
const fieldsOf = (file: TasksFile): readonly string[] => {
  const { tasks, ...rest } = asRecord(JSON.parse(writeTasksFile(file)));
  const at = (where: string, value: unknown) =>
    Object.keys(asRecord(value)).map((name) => `${where} ${JSON.stringify(name)}`);
  return [
    ...at("file", rest),
    ...asList(tasks).flatMap((task) => {
      const { id, changes } = asRecord(task);
      return [
        // Said only of a deleted task, and another change may bring it back.
        ...at(`${String(id)}`, task).filter((field) => !field.endsWith(' "deleted"')),
        ...asList(changes).flatMap((change) => {
          const { id: changeId, set } = asRecord(change);
          const where = `${String(id)} ${String(changeId)}`;
          return [...at(where, change), ...at(`${where} set`, { ...asRecord(set) })];
        }),
      ];
    }),
  ];
};

test("every task, change and field the format does not know, of either file, is in the result", () => {
  // The same change is the same on every device, so its known fields are, too.
  const known = / set "(title|status|day|deleted)"$/;
  fc.assert(
    fc.property(files, ([a, b]) => {
      const merged = new Set(fieldsOf(mergeTasks(a, b)));
      const lost = [...fieldsOf(a), ...fieldsOf(b)].filter(
        (field) => !known.test(field) && !merged.has(field),
      );
      expect(lost).toEqual([]);
    }),
  );
});

test("devices that each have some of the changes have them all, as they were made, once merged", () => {
  const shared = anyTasksFile.chain((file) => {
    const count = file.tasks.reduce((sum, { changes }) => sum + changes.length, 0);
    const holders = fc.array(fc.constantFrom("a", "b", "both"), {
      minLength: count,
      maxLength: count,
    });
    return holders.map((heldBy) => ({ file, heldBy }));
  });
  fc.assert(
    fc.property(shared, ({ file, heldBy }) => {
      const partOf = (device: string): TasksFile => {
        let index = -1;
        const tasks = file.tasks.map((task) => ({
          ...task,
          changes: task.changes.filter(() => {
            index += 1;
            return heldBy[index] === device || heldBy[index] === "both";
          }),
        }));
        return readAny({ ...file, tasks: tasks.filter(({ changes }) => changes.length > 0) });
      };
      const merged = writeTasksFile(mergeTasks(partOf("a"), partOf("b")));
      const whole = JSON.stringify(file);
      const byId = (text: string) => {
        const { tasks, ...rest } = asRecord(comparable(text));
        return {
          ...rest,
          tasks: new Map(asList(tasks).map((task) => [asRecord(task)["id"], task])),
        };
      };
      expect(byId(merged)).toEqual(byId(whole));
      // And the values beside the changes are what the changes come to.
      const values = (tasks: TasksFile["tasks"]) =>
        new Map(
          tasks.map(({ id, title, status, day, deleted }) => [id, { title, status, day, deleted }]),
        );
      expect(values(read(merged).tasks)).toEqual(values(read(whole).tasks));
    }),
  );
});
