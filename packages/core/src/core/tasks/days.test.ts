import { expect, test } from "vitest";
import { dayLabel, isDay, localDay } from "./days.ts";

test("a day is a date in the calendar", () => {
  expect(["2026-12-23", "2028-02-29"].every(isDay)).toBe(true);
  expect(["2026-2-3", "2026-02-29", "2026-13-01", "", "明天", "2026-12-23T00:00"].some(isDay)).toBe(
    false,
  );
});

test("the local day of a moment is the date on this device's calendar", () => {
  expect(localDay(new Date(2026, 11, 23, 0, 0))).toBe("2026-12-23");
  expect(localDay(new Date(2027, 0, 5, 23, 59))).toBe("2027-01-05");
});

test.each([
  ["2026-12-23", "今天"],
  ["2026-12-24", "明天"],
  ["2026-12-21", "12/21 過期"],
  ["2026-12-28", "12/28 週一"],
  ["2027-01-03", "1/3 週日"],
  // A year or more away, the date alone would be taken for the nearer one.
  ["2027-12-23", "2027/12/23 週四"],
  ["2025-12-20", "2025/12/20 過期"],
])("an open task on %s reads %s", (day, label) => {
  expect(dayLabel(day, "2026-12-23", "open")).toBe(label);
});

test("tomorrow is found across a month and a year", () => {
  expect(dayLabel("2027-01-01", "2026-12-31", "open")).toBe("明天");
  expect(dayLabel("2026-03-01", "2026-02-28", "open")).toBe("明天");
});

test("a finished task is never overdue", () => {
  expect(dayLabel("2026-12-21", "2026-12-23", "done")).toBe("12/21");
  expect(dayLabel("2026-12-26", "2026-12-23", "cancelled")).toBe("12/26");
  expect(dayLabel("2026-12-23", "2026-12-23", "done")).toBe("今天");
});
