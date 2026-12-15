import { describe, expect, test } from "vitest";
import { createLock } from "./lock.ts";

/** Lets every pending promise callback run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("lock", () => {
  test("is held by one holder at a time; the next gets it once it is released", async () => {
    const lock = createLock();
    const events: string[] = [];
    const first = await lock.acquire();
    events.push("first acquired");
    const second = lock.acquire().then((token) => {
      events.push("second acquired");
      return token;
    });
    await flush();
    expect(events).toEqual(["first acquired"]);
    lock.release(first);
    events.push("first released");
    lock.release(await second);
    expect(events).toEqual(["first acquired", "first released", "second acquired"]);
  });

  test("hands itself to waiters in the order they asked", async () => {
    const lock = createLock();
    const order: number[] = [];
    const holder = await lock.acquire();
    const waiters = [1, 2, 3].map((n) =>
      lock.acquire().then((token) => {
        order.push(n);
        lock.release(token);
      }),
    );
    lock.release(holder);
    await Promise.all(waiters);
    expect(order).toEqual([1, 2, 3]);
  });

  test("is free again after a holder that failed releases it", async () => {
    const lock = createLock();
    const failing = async () => {
      const token = await lock.acquire();
      try {
        throw new Error("the holder failed");
      } finally {
        lock.release(token);
      }
    };
    await expect(failing()).rejects.toThrow("the holder failed");
    const next = await Promise.race([lock.acquire(), flush().then(() => "still held")]);
    expect(next).not.toBe("still held");
  });

  test("refuses a release by someone who does not hold it", async () => {
    const lock = createLock();
    const token = await lock.acquire();
    expect(() => lock.release(token + 1)).toThrow("does not hold the lock");
    lock.release(token);
    expect(() => lock.release(token)).toThrow("does not hold the lock");
  });
});
