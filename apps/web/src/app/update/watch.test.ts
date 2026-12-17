import { afterEach, describe, expect, test, vi } from "vitest";
import { watchForUpdates } from "./watch.ts";

const HOUR = 60 * 60 * 1000;

describe("watchForUpdates", () => {
  let stop = (): void => {};
  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  test("checks when the app comes back to the foreground", () => {
    const check = vi.fn<() => Promise<void>>(async () => {});
    stop = watchForUpdates(check);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(check).toHaveBeenCalledTimes(1);
  });

  test("checks every hour while the app stays open", () => {
    vi.useFakeTimers();
    const check = vi.fn<() => Promise<void>>(async () => {});
    stop = watchForUpdates(check);
    vi.advanceTimersByTime(HOUR - 1);
    expect(check).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(check).toHaveBeenCalledTimes(1);
  });

  test("stops checking once stopped", () => {
    vi.useFakeTimers();
    const check = vi.fn<() => Promise<void>>(async () => {});
    watchForUpdates(check)();
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(HOUR);
    expect(check).not.toHaveBeenCalled();
  });
});
