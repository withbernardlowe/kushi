import { expect, test } from "vitest";
import { chosen, withoutLocalPaths } from "./observe.ts";
import type { RetriedTest } from "./results.ts";

const failed = (fullName: string): RetriedTest => ({
  outcome: "failed",
  fullName,
  project: "node",
  browser: null,
  errors: [],
});

test("only the named tests are observed, or every failed one when none is named", () => {
  const tests = [failed("a.test.ts > saves"), failed("b.test.ts > opens")];
  expect(chosen(tests, ["opens"])).toEqual([tests[1]]);
  expect(chosen(tests, [])).toEqual(tests);
  expect(chosen(tests, ["closes"])).toEqual([]);
});

test("an error's paths lose the checkout's folder and the home folder", () => {
  const text = "at /home/me/src/kushi/apps/a.ts:1, cache /home/me/.cache/x, in /home/me/src/kushi";
  expect(withoutLocalPaths(text, "/home/me/src/kushi/", "/home/me")).toBe(
    "at apps/a.ts:1, cache ~/.cache/x, in .",
  );
});
