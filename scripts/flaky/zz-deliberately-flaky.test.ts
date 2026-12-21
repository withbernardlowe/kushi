import { expect, test } from "vitest";

// TEMPORARY: verifies CI's retry and flaky recording (spec #255). Fails on the
// first attempt and passes on the retry. Remove after verification.
let attempt = 0;

test("deliberately flaky (temporary, spec #255)", () => {
  attempt += 1;
  expect(attempt).toBeGreaterThan(1);
});
