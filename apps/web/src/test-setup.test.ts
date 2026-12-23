import { expect, test } from "vitest";
import { page } from "vitest/browser";

// Two tests in order: the second starts after one that left a setting behind,
// as the first test of a file does after another file in the same browser.
test("a test may leave a setting in localStorage, and the window narrow", async () => {
  await page.viewport(390, 844);
  localStorage.setItem("kushi-test-setup", "left behind");
  expect(localStorage.length).toBe(1);
});

test("the next test starts with localStorage empty, on a computer's window", () => {
  expect(innerWidth).toBe(1280);
  expect(localStorage.length).toBe(0);
});
