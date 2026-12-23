import * as fc from "fast-check";
import { expect, test } from "vitest";
import { writeTasksFile } from "./tasks-file.ts";
import { anyTasksFile, asList, asRecord, comparable, read } from "./tasks-file-testing.ts";
import { changeTask } from "./task.ts";

test("reading a file and writing it back keeps every change and every field it does not know", () => {
  fc.assert(
    fc.property(anyTasksFile, (file) => {
      const text = JSON.stringify(file);
      const written = writeTasksFile(read(text));
      expect(comparable(written)).toEqual(comparable(text));
      // And a second time changes nothing.
      expect(writeTasksFile(read(written))).toBe(written);
    }),
  );
});

test("changing one task keeps the fields it does not know too", () => {
  fc.assert(
    fc.property(
      anyTasksFile.filter(({ tasks }) => tasks.length > 0),
      (file) => {
        const text = JSON.stringify(file);
        const changed = changeTask(
          read(text),
          "t-0",
          { title: "一個不會隨機產生的標題" },
          { at: new Date(2026, 11, 23), changeId: "c-new" },
        );
        const { tasks, ...rest } = asRecord(JSON.parse(writeTasksFile(changed)));
        const [first, ...others] = asList(tasks).map(asRecord);
        const changes = asList(first?.["changes"]);
        expect(first?.["title"]).toBe("一個不會隨機產生的標題");
        expect(asRecord(changes.at(-1))["id"]).toBe("c-new");
        const before = { ...rest, tasks: [{ ...first, changes: changes.slice(0, -1) }, ...others] };
        expect(comparable(JSON.stringify(before))).toEqual(comparable(text));
      },
    ),
  );
});
