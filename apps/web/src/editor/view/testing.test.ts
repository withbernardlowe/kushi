import { afterEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { mountForTest, placeCaret, unmountAll, whileRunning } from "./testing.ts";

afterEach(unmountAll);

describe("a long input loop that times out", () => {
  // Times out on purpose, so it is expected to fail; what this checks is
  // that the test after it still gets only its own input.
  test.fails("stops sending input once its test has timed out", async ({ signal }) => {
    const view = mountForTest("");
    for (const _ of whileRunning(signal, 1000)) await userEvent.keyboard("x");
    expect(view.text()).toHaveLength(1000);
  }, 300);

  test("leaves the tests after it alone", async () => {
    const view = mountForTest("");
    await placeCaret(view, 0, 0);
    await userEvent.keyboard("ab");
    await view.settled();
    expect(view.text()).toBe("ab");
  });
});
