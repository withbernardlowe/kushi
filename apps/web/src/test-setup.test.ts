import { expect, test } from "vitest";

// Two tests in order: the second starts after one that left a setting behind,
// as the first test of a file does after another file in the same browser.
test("a test may leave a setting in localStorage", () => {
  localStorage.setItem("kushi-test-setup", "left behind");
  expect(localStorage.length).toBe(1);
});

test("the next test starts with localStorage empty", () => {
  expect(localStorage.length).toBe(0);
});
