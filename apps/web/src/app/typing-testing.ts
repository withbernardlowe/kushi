import { cdp, page, userEvent } from "vitest/browser";
import { expect } from "vitest";
import { panic } from "@kushi/core/lib/result/index.ts";
import { createManualClock } from "@kushi/core/core/saving/manual-clock.ts";
import { createMemoryVault } from "@kushi/core/core/vault/memory-vault.ts";
import { fakeVaultSource } from "../adapters/fake-vault-source.ts";
import { renderApp } from "./testing.tsx";

/** The last line of the note `openLongNote` opens; the first is 0. */
export const LAST = 79;
const LONG = Array.from({ length: LAST + 1 }, (_, index) => `第${index}列`).join("\n");

/** Opens a note longer than the screen. */
export const openLongNote = async () => {
  const clock = createManualClock();
  const vault = createMemoryVault({ name: "筆記庫", files: { "長文.md": LONG } });
  const source = fakeVaultSource({ start: { _tag: "Ready", vault } });
  await renderApp("/n/長文.md", source, { clock });
  await expect.element(line(0)).toBeVisible();
  return { vault, clock };
};

/** A line of the long note, by the text it was opened with. */
export const line = (index: number) =>
  page.getByRole("textbox").getByText(`第${index}列`, { exact: true });

/**
 * Puts the caret on a line. The first line is tapped before it: in Firefox
 * the click that brings the focus into a note leaves the caret on the first
 * line, wherever it was, on a computer too.
 */
export const tapLine = async (index: number) => {
  await userEvent.click(line(0));
  await userEvent.click(line(index));
};

export const editor = () =>
  document.querySelector<HTMLElement>(".kushi-editor-text") ?? panic("no editor on screen");

/** Once the browser has drawn a frame, and told of the scrolling in it. */
export const frame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

/** The line the caret is on, against the part of the window the keyboard and the bars leave. */
export const caretLine = () => {
  const selected = document.getSelection()?.focusNode ?? panic("no caret");
  const element = selected instanceof Element ? selected : selected.parentElement;
  const box = (element?.closest(".kushi-line") ?? panic("not in a line")).getBoundingClientRect();
  const viewport = window.visualViewport ?? panic("no visual viewport");
  const bar = page.getByRole("banner").element().getBoundingClientRect();
  return {
    belowTheTopBar: box.top >= Math.max(viewport.offsetTop, bar.bottom),
    aboveTheKeyboard: box.bottom <= viewport.offsetTop + viewport.height,
  };
};
export const IN_SIGHT = { belowTheTopBar: true, aboveTheKeyboard: true };

/** Shows `text` as the IME composition in progress, as an IME does for each key. Chromium only. */
export const compose = async (text: string): Promise<void> => {
  await cdp().send("Input.imeSetComposition", {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });
};
