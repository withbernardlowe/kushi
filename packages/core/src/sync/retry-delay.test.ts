import { expect, test } from "vitest";
import { nextRetryDelay } from "./retry-delay.ts";

const SECOND = 1000;

test("a file the server failed on is tried again 15 s later, then twice as long each time, up to 5 minutes", () => {
  const delays: number[] = [];
  let delay: number | undefined;
  for (let failed = 0; failed < 7; failed += 1) {
    delay = nextRetryDelay(delay, true);
    if (delay !== undefined) delays.push(delay / SECOND);
  }
  expect(delays).toEqual([15, 30, 60, 120, 240, 300, 300]);
});

test("a sync where nothing failed sets it back to the start", () => {
  expect(nextRetryDelay(120 * SECOND, false)).toBeUndefined();
  expect(nextRetryDelay(nextRetryDelay(120 * SECOND, false), true)).toBe(15 * SECOND);
});
