// Typing in a note with a phone's keyboard up (MobileShell in
// docs/design-system.md): the line typed in stays in sight, and the top bar
// makes way for it. A real keyboard, its animation and its IME are left to a
// real phone (docs/agents/testing.md).
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import { act } from "react";
import { panic } from "@kushi/core/lib/result/index.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { inChromium, mouse } from "../editor/view/testing.ts";
import {
  emulateTouchScreen,
  renderApp,
  showKeyboard,
  showOnComputer,
  showOnPhone,
  touchDrag,
  unmountApps,
} from "./testing.tsx";

beforeEach(() => showOnPhone());
afterEach(unmountApps);

const LAST = 79;
const LONG = Array.from({ length: LAST + 1 }, (_, index) => `第${index}列`).join("\n");

const line = (index: number) =>
  page.getByRole("textbox").getByText(`第${index}列`, { exact: true });
/**
 * Puts the caret on a line. The first line is tapped before it: in Firefox
 * the click that brings the focus into a note leaves the caret on the first
 * line, wherever it was, on a computer too.
 */
const tapLine = async (index: number) => {
  await userEvent.click(line(0));
  await userEvent.click(line(index));
};
const editor = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");
const topBar = () => page.getByRole("banner");
const caretBox = () =>
  (document.querySelector(".kushi-caret") ?? panic("no caret")).getBoundingClientRect();
const frame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

/** Opens a note longer than the screen. */
const openLongNote = async () => {
  const clock = createManualClock();
  const vault = createMemoryVault({ name: "筆記庫", files: { "長文.md": LONG } });
  const source = fakeVaultSource({ start: { _tag: "Ready", vault } });
  await renderApp("/n/長文.md", source, { clock });
  await expect.element(line(0)).toBeVisible();
  return { vault, clock };
};

/** The line the caret is on, against the part of the window the keyboard and the bars leave. */
const caretLine = () => {
  const selected = document.getSelection()?.focusNode ?? panic("no caret");
  const element = selected instanceof Element ? selected : selected.parentElement;
  const box = (element?.closest(".kushi-line") ?? panic("not in a line")).getBoundingClientRect();
  const viewport = window.visualViewport ?? panic("no visual viewport");
  const bar = topBar().element().getBoundingClientRect();
  return {
    belowTheTopBar: box.top >= Math.max(viewport.offsetTop, bar.bottom),
    aboveTheKeyboard: box.bottom <= viewport.offsetTop + viewport.height,
  };
};
const IN_SIGHT = { belowTheTopBar: true, aboveTheKeyboard: true };

/** The two ways a browser makes room for a keyboard. */
const KEYBOARDS = [
  ["covers the window", (height: number) => showKeyboard(height)],
  ["makes the window smaller", (height: number) => showOnPhone(390, height)],
] as const;

describe.each(KEYBOARDS)("the line typed in, with a keyboard that %s", (_, keyboard) => {
  test("is in sight once the keyboard is up, tapped in the screen's lower half", async () => {
    await openLongNote();
    await tapLine(24);
    expect(caretBox().top).toBeGreaterThan(600);
    await keyboard(420);
    await expect.poll(caretLine).toEqual(IN_SIGHT);
  });

  test("stays in sight typing and breaking lines at the end of a long note", async () => {
    await openLongNote();
    await tapLine(LAST);
    await keyboard(420);
    await expect.poll(caretLine).toEqual(IN_SIGHT);
    await userEvent.keyboard("字");
    await expect.poll(caretLine).toEqual(IN_SIGHT);
    for (let count = 0; count < 12; count += 1) {
      await userEvent.keyboard("{Enter}行");
      await expect.poll(caretLine).toEqual(IN_SIGHT);
    }
  });

  test("comes back into sight as typing goes on after scrolling away", async () => {
    await openLongNote();
    await tapLine(24);
    await keyboard(420);
    await expect.poll(caretLine).toEqual(IN_SIGHT);
    for (const by of [-600, 900]) {
      scrollBy(0, by);
      expect(caretLine()).not.toEqual(IN_SIGHT);
      await userEvent.keyboard("字");
      await expect.poll(caretLine).toEqual(IN_SIGHT);
    }
  });
});

test("the page stays where it was scrolled to when the keyboard goes", async () => {
  await openLongNote();
  await tapLine(24);
  await showKeyboard(420);
  await expect.poll(caretLine).toEqual(IN_SIGHT);
  scrollTo(0, 1200);
  await frame();
  await showKeyboard(844);
  await frame();
  expect(scrollY).toBe(1200);
});

test("a notice that comes while typing is above the keyboard and not over the line", async () => {
  const { vault, clock } = await openLongNote();
  await tapLine(LAST);
  await showKeyboard(420);
  vault.failWrites(true);
  await userEvent.keyboard("字");
  clock.advance(1000);
  const notice = page.getByRole("status", { name: "通知" });
  await expect.element(notice.getByText(/沒有存進去/)).toBeVisible();
  const { top, bottom } = notice.element().getBoundingClientRect();
  expect(bottom).toBeLessThanOrEqual(420);
  await expect.poll(() => caretBox().bottom <= top).toBe(true);
  await expect.poll(caretLine).toEqual(IN_SIGHT);
});

test("the link suggestions open where the keyboard does not cover them", async () => {
  await openLongNote();
  await tapLine(LAST);
  await showKeyboard(420);
  await userEvent.keyboard("{Enter}[[[[長");
  const list = page.getByRole("listbox");
  await expect.element(list.getByRole("option")).toBeVisible();
  await expect
    .poll(() => {
      const { top, bottom } = list.element().getBoundingClientRect();
      return top >= 0 && bottom <= 420;
    })
    .toBe(true);
});

describe.runIf(inChromium)("composing with an IME while the line is out of sight", () => {
  /** Shows `text` as the composition in progress, as an IME does for each key. */
  const compose = (text: string) =>
    cdp().send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });

  test("scrolls to it, and the composition goes on to the word chosen", async () => {
    await openLongNote();
    await tapLine(LAST);
    await userEvent.keyboard("{Enter}");
    await showKeyboard(420);
    let ended = 0;
    editor().addEventListener("compositionend", () => (ended += 1));
    await compose("ㄓ");
    await expect.poll(caretLine).toEqual(IN_SIGHT);
    scrollBy(0, -900);
    expect(caretLine()).not.toEqual(IN_SIGHT);
    await compose("ㄓㄨˋ");
    await expect.poll(caretLine).toEqual(IN_SIGHT);
    // The keyboard makes itself higher for its candidates.
    await showKeyboard(360);
    await expect.poll(caretLine).toEqual(IN_SIGHT);
    await compose("注音");
    expect(ended).toBe(0);
    await cdp().send("Input.insertText", { text: "注音" });
    await expect.poll(() => ended).toBe(1);
    await expect
      .poll(() => Array.from(document.querySelectorAll(".kushi-line")).at(-1)?.textContent)
      .toBe("注音");
  });
});

describe("the top bar while typing", () => {
  const immersed = () => topBar().element().getAttribute("data-immersed");

  // Only the event: `userEvent.wheel` moves the mouse there too, which brings the bar back.
  const wheel = (deltaY: number) =>
    editor().dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true }));

  /** Types in the middle of the note, the keyboard up: the top bar has gone. */
  const typeImmersed = async () => {
    await openLongNote();
    await tapLine(24);
    await showKeyboard(420);
    await userEvent.keyboard("字");
    await expect.poll(() => getComputedStyle(topBar().element()).opacity).toBe("0");
  };

  test("comes back scrolling back up, and not scrolling on", async () => {
    await typeImmersed();
    wheel(200);
    await frame();
    expect(immersed()).toBe("true");
    wheel(-200);
    await expect.poll(() => getComputedStyle(topBar().element()).opacity).toBe("1");
    await userEvent.keyboard("字");
    await expect.poll(immersed).toBe("true");
  });

  test.runIf(inChromium)("comes back pulling the page down with a finger", async () => {
    await emulateTouchScreen();
    await typeImmersed();
    await touchDrag({ x: 200, y: 300 }, { x: 200, y: 200 });
    await frame();
    expect(immersed()).toBe("true");
    await touchDrag({ x: 200, y: 200 }, { x: 205, y: 300 });
    await expect.poll(immersed).toBe("false");
  });

  test("comes back once the keyboard goes, though the note keeps the focus", async () => {
    await typeImmersed();
    await showKeyboard(844);
    await expect.poll(immersed).toBe("false");
    expect(document.activeElement).toBe(editor());
  });

  test.runIf(inChromium)(
    "comes back once a keyboard that made the window smaller goes",
    async () => {
      await emulateTouchScreen();
      await openLongNote();
      await userEvent.click(line(20));
      await showOnPhone(390, 420);
      await expect.poll(() => document.documentElement.dataset["keyboard"]).toBe("up");
      await userEvent.keyboard("字");
      await expect.poll(immersed).toBe("true");
      await showOnPhone(390, 844);
      await expect.poll(immersed).toBe("false");
    },
  );

  test("comes back when the note loses the focus", async () => {
    await typeImmersed();
    act(() => editor().blur());
    await expect.poll(immersed).toBe("false");
  });

  test("its buttons can still be tabbed to, which brings it back", async () => {
    await typeImmersed();
    const more = page.getByRole("button", { name: "這篇筆記的選單" });
    for (let count = 0; count < 5 && document.activeElement !== more.element(); count += 1) {
      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    }
    await expect.element(more).toHaveFocus();
    await expect.poll(immersed).toBe("false");
  });

  test("on a computer only the mouse brings it back, not scrolling or losing the focus", async () => {
    await showOnComputer();
    await openLongNote();
    await userEvent.click(line(10));
    await userEvent.keyboard("字");
    await expect.poll(immersed).toBe("true");
    wheel(-200);
    act(() => editor().blur());
    await frame();
    expect(immersed()).toBe("true");
    await mouse.move(600, 300);
    await mouse.move(610, 310);
    await expect.poll(immersed).toBe("false");
  });
});
