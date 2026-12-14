import { describe, expect, test } from "vitest";
import { anchorOf, interleaved, judge, median, report } from "./comparison.ts";

describe("median", () => {
  test("is the middle sample of an odd number of samples", () => {
    expect(median([5, 1, 3])).toBe(3);
  });

  test("is the mean of the two middle samples of an even number", () => {
    expect(median([4, 1, 2, 10])).toBe(3);
  });
});

describe("interleaved", () => {
  test("measures each version once a round, swapping which goes first", () => {
    expect(interleaved(4)).toEqual([
      ["anchor", "current"],
      ["current", "anchor"],
      ["anchor", "current"],
      ["current", "anchor"],
    ]);
  });
});

describe("judge", () => {
  test("compares each scenario's medians, current over anchor", () => {
    expect(judge([{ scenario: "typing", anchor: [1, 2, 3], current: [2, 3, 9] }])).toEqual([
      { scenario: "typing", anchor: 2, current: 3, ratio: 1.5, slower: true },
    ]);
  });

  test("calls a scenario slower when its ratio is above 1.2", () => {
    const verdicts = judge([
      { scenario: "at the limit", anchor: [5], current: [6] },
      { scenario: "past it", anchor: [5], current: [6.05] },
    ]);
    expect(verdicts.map((verdict) => verdict.slower)).toEqual([false, true]);
  });
});

describe("report", () => {
  const verdicts = [
    { scenario: "typing in the middle", anchor: 0.42, current: 0.45, ratio: 1.0714, slower: false },
    { scenario: "a line break", anchor: 1.5, current: 3.75, ratio: 2.5, slower: true },
  ];

  test("lists both versions' medians and the ratio of every scenario", () => {
    const text = report(verdicts, "abc1234");
    expect(text).toContain("typing in the middle  0.42 ms  0.45 ms  1.07×");
    expect(text).toContain("a line break          1.50 ms  3.75 ms  2.50×  slower");
  });

  test("when a scenario is slower, names it and says what to do next", () => {
    const text = report(verdicts, "abc1234");
    expect(text).toContain(
      "perf:compare failed: a line break is more than 1.2× the anchor (abc1234)",
    );
    expect(text).toContain("fix it");
    expect(text).toContain("scripts/perf/anchor.txt");
  });

  test("when no scenario is slower, says it passed", () => {
    const text = report(verdicts.slice(0, 1), "abc1234");
    expect(text).toContain(
      "perf:compare passed: no scenario is more than 1.2× the anchor (abc1234)",
    );
    expect(text).not.toContain("fix it");
  });
});

describe("anchorOf", () => {
  test("is the commit in the anchor file, past its comments", () => {
    const text =
      "# The version perf:compare measures against.\n\n0123456789abcdef0123456789abcdef01234567\n";
    expect(anchorOf(text)).toBe("0123456789abcdef0123456789abcdef01234567");
  });

  test("is undefined when the file holds no full commit hash", () => {
    expect(anchorOf("# nothing yet\n")).toBeUndefined();
    expect(anchorOf("abc1234\n")).toBeUndefined();
  });
});
