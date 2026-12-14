import { describe, expect, test } from "vitest";
import {
  domChangesMismatch,
  lineRanges,
  LONG_NOTE,
  noteOf,
  PASSAGE,
  p95,
  percentile,
  SHORT_NOTE,
  section,
  sectionStart,
} from "./performance-testing.ts";

describe("percentile", () => {
  test("is the nearest-rank value: the smallest sample at or above the fraction", () => {
    const samples = [5, 1, 4, 2, 3];
    expect(percentile(samples, 0.2)).toBe(1);
    expect(percentile(samples, 0.5)).toBe(3);
    expect(percentile(samples, 0.6)).toBe(3);
    expect(percentile(samples, 0.61)).toBe(4);
    expect(percentile(samples, 1)).toBe(5);
  });

  test("leaves the samples in their order", () => {
    const samples = [3, 1, 2];
    percentile(samples, 0.5);
    expect(samples).toEqual([3, 1, 2]);
  });

  test("of no samples is NaN", () => {
    expect(percentile([], 0.5)).toBeNaN();
  });
});

describe("p95", () => {
  test("of 30 samples is the 29th smallest", () => {
    const samples = Array.from({ length: 30 }, (_, index) => 30 - index);
    expect(p95(samples)).toBe(29);
  });

  test("of 20 samples is the 19th smallest", () => {
    const samples = Array.from({ length: 20 }, (_, index) => index + 1);
    expect(p95(samples)).toBe(19);
  });
});

describe("noteOf", () => {
  test("is the opening alone when no length is asked for", () => {
    expect(noteOf(0)).toBe("---\ntitle: 一萬字的筆記\ntags:\n  - 效能\n---\n# 一萬字的筆記\n\n");
  });

  test("adds sections after the opening, in order, until the note is long enough", () => {
    const opening = noteOf(0);
    expect(noteOf(opening.length + 1)).toBe(opening + section(1));
    const twoSections = opening + section(1) + section(2);
    expect(noteOf(twoSections.length)).toBe(twoSections);
    expect(noteOf(twoSections.length + 1)).toBe(twoSections + section(3));
  });

  test("the long note is at least 10,000 characters", () => {
    expect(LONG_NOTE.length).toBeGreaterThanOrEqual(10_000);
  });
});

describe("SHORT_NOTE", () => {
  test("is the long note's opening and its first two sections", () => {
    expect(SHORT_NOTE).toBe(noteOf(0) + section(1) + section(2));
    expect(LONG_NOTE.startsWith(SHORT_NOTE)).toBe(true);
  });
});

describe("PASSAGE", () => {
  test("is the first section's heading, a blank line, and 30 characters of its paragraph", () => {
    expect(PASSAGE).toBe(
      "## 第 1 節：整理筆記的想法\n\n今天把**筆記系統**的想法重新整理一遍，把 *草稿* 和定",
    );
  });
});

describe("sectionStart", () => {
  test("is the line of the section's heading", () => {
    const lines = LONG_NOTE.split("\n");
    expect(lines[sectionStart(LONG_NOTE, 1)]).toBe("## 第 1 節：整理筆記的想法");
    expect(lines[sectionStart(LONG_NOTE, 7)]).toBe("## 第 7 節：整理筆記的想法");
    expect(sectionStart(LONG_NOTE, 2) - sectionStart(LONG_NOTE, 1)).toBe(
      section(1).split("\n").length - 1,
    );
  });

  test("of a section the note does not have is a defect", () => {
    expect(() => sectionStart(SHORT_NOTE, 3)).toThrow("no section 3");
  });
});

describe("domChangesMismatch", () => {
  test("is undefined when both notes made as many changes", () => {
    expect(domChangesMismatch(["+ div", "- div"], ["- div", "+ div"])).toBeUndefined();
  });

  test("gives both counts", () => {
    expect(domChangesMismatch(["+ div", "- div"], ["+ div"])).toBe(
      [
        "the long note made 2 DOM changes, the short note 1",
        "only in the long note:",
        "  1 × - div",
      ].join("\n"),
    );
  });

  test("lists the changes only one side made, how many of each, most first", () => {
    const long = ["+ div.kushi-line", "- div.kushi-line", "- div.kushi-line", "#text in span"];
    const short = ["+ div.kushi-line", "@class on div"];
    expect(domChangesMismatch(long, short)).toBe(
      [
        "the long note made 4 DOM changes, the short note 2",
        "only in the long note:",
        "  2 × - div.kushi-line",
        "  1 × #text in span",
        "only in the short note:",
        "  1 × @class on div",
      ].join("\n"),
    );
  });
});

describe("lineRanges", () => {
  test("joins consecutive lines into ranges", () => {
    expect(lineRanges([0, 1, 2, 3, 5, 7, 8])).toEqual(["0-3", "5", "7-8"]);
  });

  test("of no lines is empty", () => {
    expect(lineRanges([])).toEqual([]);
  });
});
