import { describe, expect, test } from "vitest";
import { withClipboard } from "./testing.ts";

/** Waits a few macrotasks, long enough for another holder to slip in if it could. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("withClipboard", () => {
  test("runs two holders started together one after the other, never interleaved", async () => {
    const events: string[] = [];
    const hold = (name: string) =>
      withClipboard(async () => {
        events.push(`${name} start`);
        await pause();
        events.push(`${name} end`);
        return name;
      });
    const results = await Promise.all([hold("a"), hold("b")]);
    expect(results).toEqual(["a", "b"]);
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
