import { describe, expect, test } from "vitest";
import { LONG_NOTE, noteOf, p95, percentile, section } from "./performance-testing.ts";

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
