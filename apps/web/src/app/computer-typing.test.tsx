// Typing in a long note on a computer (NoteText in docs/design-system.md):
// the page follows the line typed in, and stays put for the mouse. With a
// phone's keyboard: phone-typing.test.tsx.
import { afterEach, describe, expect, onTestFinished, test } from "vitest";
import { cdp, userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import {
  inChromium,
  mouse,
  ONE_CALL_AT_A_TIME_TIMEOUT_MS,
  whileRunning,
} from "../editor/view/testing.ts";
import { unmountApps } from "./testing.tsx";
import {
  caretLine,
  compose,
  editor,
  frame,
  IN_SIGHT,
  line,
  openLongNote,
} from "./typing-testing.ts";

afterEach(unmountApps);

/** Scrolls so that the window's bottom edge cuts line `index` in half. Returns a point in the half that shows. */
const cutAtTheBottom = async (index: number) => {
  const before = line(index).element().getBoundingClientRect();
  scrollBy(0, (before.top + before.bottom) / 2 - innerHeight);
  await frame();
  const { left, top, bottom } = line(index).element().getBoundingClientRect();
  expect(bottom).toBeGreaterThan(innerHeight);
  return { x: left + 20, y: (top + innerHeight) / 2 };
};

// 26 key presses and clicks, one call at a time.
test(
  "the line typed in stays in sight at the window's bottom, only just scrolled to",
  {
    timeout: ONE_CALL_AT_A_TIME_TIMEOUT_MS,
  },
  async ({ signal }) => {
    await openLongNote();
    await userEvent.click(line(40));
    await cutAtTheBottom(40);
    await userEvent.keyboard("字");
    await expect.poll(caretLine).toEqual(IN_SIGHT);
    const keys = Array.from({ length: 12 }, () => ["{Enter}", "行"]).flat();
    for (const key of whileRunning(signal, keys)) {
      await userEvent.keyboard(key);
      await expect.poll(caretLine).toEqual(IN_SIGHT);
    }
    // Not to the middle, as typewriter scrolling would.
    const caret = document.querySelector(".kushi-caret")?.getBoundingClientRect();
    expect(caret?.bottom).toBeGreaterThan(innerHeight - 60);
  },
);

test("the page stays where it was scrolled to, until typing goes on", async () => {
  await openLongNote();
  await userEvent.click(line(40));
  // The caret's line is below the window, then above it.
  for (const away of [0, document.documentElement.scrollHeight]) {
    await userEvent.keyboard("字");
    await expect.poll(caretLine).toEqual(IN_SIGHT);
    // Firefox scrolls to what was typed by itself too, up to a frame later.
    await frame();
    await frame();
    scrollTo(0, away);
    const there = scrollY;
    await frame();
    await frame();
    expect(scrollY).toBe(there);
    expect(caretLine()).not.toEqual(IN_SIGHT);
    await userEvent.keyboard("字");
    await expect.poll(caretLine).toEqual(IN_SIGHT);
  }
});

test("a key that the editor moves the caret for itself brings the page back too", async () => {
  await openLongNote();
  await userEvent.click(line(40));
  await userEvent.keyboard("{Home}- ");
  scrollTo(0, 0);
  await userEvent.keyboard("{ArrowLeft}");
  await expect.poll(caretLine).toEqual(IN_SIGHT);
});

describe("the page does not move", () => {
  test("clicking a line the window's bottom edge cuts", async () => {
    await openLongNote();
    await userEvent.click(line(5));
    const { x, y } = await cutAtTheBottom(40);
    const there = scrollY;
    await mouse.click(x, y);
    await expect.poll(() => document.getSelection()?.focusNode?.textContent).toBe("第40列");
    await frame();
    expect(scrollY).toBe(there);
  });

  test("clicking in selected text there, which the browser unselects once released", async () => {
    await openLongNote();
    await userEvent.click(line(5));
    line(40).element().scrollIntoView({ block: "center" });
    const text = line(40).element().getBoundingClientRect();
    await mouse.down(text.left + 2, text.top + 5);
    await mouse.move(text.left + 60, text.top + 5);
    await mouse.up(text.left + 60, text.top + 5);
    await expect.poll(() => document.getSelection()?.isCollapsed).toBe(false);
    const { x, y } = await cutAtTheBottom(40);
    const there = scrollY;
    await mouse.click(x, y);
    await expect.poll(() => document.getSelection()?.isCollapsed).toBe(true);
    await frame();
    expect(scrollY).toBe(there);
  });

  // Upwards: a browser scrolls by itself to where a drag goes over the edge.
  test("selecting by dragging from a line there", async () => {
    await openLongNote();
    await userEvent.click(line(5));
    const { x, y } = await cutAtTheBottom(40);
    const there = scrollY;
    const to = line(37).element().getBoundingClientRect();
    await mouse.down(x, y);
    await mouse.move(to.left + 5, to.top + 5);
    await mouse.up(to.left + 5, to.top + 5);
    await expect.poll(() => document.getSelection()?.toString()).toContain("第38列");
    await frame();
    expect(scrollY).toBe(there);
  });

  test("looking around the page zoomed in", async () => {
    await openLongNote();
    await userEvent.click(line(3));
    const there = scrollY;
    const viewport = window.visualViewport ?? panic("no visual viewport");
    const zoomed = { scale: 2, height: innerHeight / 2, offsetTop: innerHeight / 2 };
    for (const [name, value] of Object.entries(zoomed)) {
      Object.defineProperty(viewport, name, { configurable: true, value });
      onTestFinished(() => void Reflect.deleteProperty(viewport, name));
    }
    viewport.dispatchEvent(new Event("scroll"));
    expect(caretLine()).not.toEqual(IN_SIGHT);
    await frame();
    expect(scrollY).toBe(there);
  });
});

describe.runIf(inChromium)("composing with an IME", () => {
  test("goes on as the page scrolls to the line", async () => {
    await openLongNote();
    await userEvent.click(line(40));
    await userEvent.keyboard("{Enter}");
    let ended = 0;
    editor().addEventListener("compositionend", () => (ended += 1));
    scrollTo(0, 0);
    expect(caretLine()).not.toEqual(IN_SIGHT);
    await compose("ㄓ");
    await expect.poll(caretLine).toEqual(IN_SIGHT);
    scrollTo(0, 0);
    await compose("ㄓㄨˋ");
    await expect.poll(caretLine).toEqual(IN_SIGHT);
    await compose("注音");
    expect(ended).toBe(0);
    await cdp().send("Input.insertText", { text: "注音" });
    await expect.poll(() => ended).toBe(1);
    await expect.poll(() => document.getSelection()?.focusNode?.textContent).toBe("注音");
  });

  // Some platforms end the composition before the page hears of the press.
  test("ending with no key pressed, scrolled away, leaves the page there", async () => {
    await openLongNote();
    await userEvent.click(line(40));
    await compose("ㄓ");
    await expect.poll(caretLine).toEqual(IN_SIGHT);
    let ended = 0;
    editor().addEventListener("compositionend", () => (ended += 1));
    scrollTo(0, 0);
    await frame();
    await cdp().send("Input.insertText", { text: "注" });
    await expect.poll(() => ended).toBe(1);
    await frame();
    expect(scrollY).toBe(0);
  });

  test("a click that ends it elsewhere does not bring the page back to it", async () => {
    await openLongNote();
    await userEvent.click(line(5));
    await compose("ㄓ");
    await expect.poll(caretLine).toEqual(IN_SIGHT);
    const { x, y } = await cutAtTheBottom(60);
    const there = scrollY;
    await mouse.click(x, y);
    await expect.poll(() => document.getSelection()?.focusNode?.textContent).toBe("第60列");
    await frame();
    expect(scrollY).toBe(there);
  });
});
