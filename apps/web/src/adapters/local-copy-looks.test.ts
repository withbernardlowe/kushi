import { expect, test } from "vitest";
import { nextLookDelay } from "./local-copy-looks.ts";

test.each([
  ["a quick look: the usual time", 10_000, 200, 10_000],
  ["a long one: ten times what it took", 10_000, 6000, 60_000],
  ["one the computer slept through for 8 hours: 10 minutes", 10_000, 8 * 3_600_000, 600_000],
  ["looks set further apart than that stay so", 3_600_000, 200, 3_600_000],
])("how long the next look waits after %s", (_, lookEvery, took, delay) => {
  expect(nextLookDelay(lookEvery, took)).toBe(delay);
});
