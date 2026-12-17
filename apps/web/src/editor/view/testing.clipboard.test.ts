import { afterEach, describe, expect, test, vi } from "vitest";
import { commands } from "vitest/browser";
import { withClipboard } from "./testing.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("withClipboard", () => {
  test("makes a second holder wait until the first is done, never interleaved", async () => {
    const events: string[] = [];
    // The first holder keeps the clipboard until the second has asked for it
    // (or, were there no lock, has started), so the second always gets its
    // chance to slip in.
    const { promise: secondTried, resolve: secondHasTried } = Promise.withResolvers<void>();
    const { promise: firstHolds, resolve: firstHasIt } = Promise.withResolvers<void>();
    const first = withClipboard(async () => {
      events.push("a start");
      firstHasIt();
      await secondTried;
      events.push("a end");
      return "a";
    });
    await firstHolds;
    const lock = commands.lockClipboard.bind(commands);
    vi.spyOn(commands, "lockClipboard").mockImplementation(() => {
      const asked = lock();
      secondHasTried();
      return asked;
    });
    const second = withClipboard(() => {
      events.push("b start");
      secondHasTried();
      events.push("b end");
      return Promise.resolve("b");
    });
    expect(await Promise.all([first, second])).toEqual(["a", "b"]);
    expect(events).toEqual(["a start", "a end", "b start", "b end"]);
  });

  test("releases the clipboard when the holder fails", async () => {
    await expect(
      withClipboard(() => Promise.reject(new Error("the holder failed"))),
    ).rejects.toThrow("the holder failed");
    const next = await Promise.race([
      withClipboard(() => Promise.resolve("got it")),
      new Promise((resolve) => setTimeout(() => resolve("still held"), 2000)),
    ]);
    expect(next).toBe("got it");
  });
});
