import { expect, test } from "vitest";
import { sizeLabel, tooLargeLabel } from "./limits.ts";

test("a size is written in powers of 1000, as the limits are set, to one decimal at most", () => {
  expect(
    [6, 12_000, 1_500_000, 1_234_567, 100_000_000, 120_400_000, 2_000_000_000].map(sizeLabel),
  ).toEqual(["6 B", "12 KB", "1.5 MB", "1.2 MB", "100 MB", "120.4 MB", "2 GB"]);
});

test("a file too large says its size and the limit it is over", () => {
  expect(tooLargeLabel(120_000_000, 100_000_000)).toBe("120 MB，超過 100 MB 的上限");
  expect(tooLargeLabel(40, 30)).toBe("40 B，超過 30 B 的上限");
});
