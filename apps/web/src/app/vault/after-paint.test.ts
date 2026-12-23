import { afterEach, describe, expect, test, vi } from "vitest";
import { afterPaint } from "./after-paint.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

/** Holds the frames asked for until `paint`. */
const holdFrames = () => {
  const held: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((frame) => held.push(frame));
  return { paint: () => held.splice(0).forEach((frame) => frame(performance.now())) };
};
const pageIs = (state: DocumentVisibilityState) =>
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);

describe("what waits for the screen to be painted", () => {
  test("runs once, after the next frame", async () => {
    const { paint } = holdFrames();
    const run = vi.fn<() => void>();
    const now = afterPaint(run);
    expect(run).not.toHaveBeenCalled();
    paint();
    // The frame is laid out and painted after its callbacks.
    expect(run).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    now();
    expect(run).toHaveBeenCalledTimes(1);
  });

  test("runs at once when told to not wait any longer", () => {
    const { paint } = holdFrames();
    const run = vi.fn<() => void>();
    afterPaint(run)();
    expect(run).toHaveBeenCalledTimes(1);
    paint();
    expect(run).toHaveBeenCalledTimes(1);
  });

  test("does not wait for a page that is hidden, or becomes so: it paints nothing", () => {
    holdFrames();
    pageIs("hidden");
    const hidden = vi.fn<() => void>();
    afterPaint(hidden);
    expect(hidden).toHaveBeenCalledTimes(1);

    pageIs("visible");
    const leaving = vi.fn<() => void>();
    afterPaint(leaving);
    expect(leaving).not.toHaveBeenCalled();
    pageIs("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(leaving).toHaveBeenCalledTimes(1);
  });
});
