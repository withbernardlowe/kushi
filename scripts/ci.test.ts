import { expect, test } from "vitest";
import { runsInCi } from "./ci.ts";

test("CI is on when the CI variable is set to anything but empty, 0 or false", () => {
  expect(runsInCi("true")).toBe(true);
  expect(runsInCi("1")).toBe(true);
  expect(runsInCi(undefined)).toBe(false);
  expect(runsInCi("")).toBe(false);
  expect(runsInCi("0")).toBe(false);
  expect(runsInCi("false")).toBe(false);
});
