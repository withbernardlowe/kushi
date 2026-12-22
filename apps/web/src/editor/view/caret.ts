import { panic } from "@kushi/core/lib/result/index.ts";
import { LINE_CLASS } from "./render.ts";

/**
 * The drawn caret: 2px wide and blinking at `duration-blink`, which the
 * native caret cannot do. The native caret stays in place but transparent,
 * so the IME still positions its candidate window from it.
 */
export type Caret = {
  /** Moves the caret to the DOM selection and restarts the blink, or hides it. */
  readonly update: () => void;
  /** Scrolls the caret into view. False when no caret is drawn, as for a selected range. */
  readonly reveal: () => boolean;
  readonly destroy: () => void;
};

export const CARET_CLASS = "kushi-caret";

export const createCaret = (container: HTMLElement, root: HTMLElement): Caret => {
  const element = document.createElement("div");
  element.className = CARET_CLASS;
  element.setAttribute("aria-hidden", "true");
  element.hidden = true;
  container.append(element);

  const update = () => {
    const rect = caretRect(root);
    if (rect === undefined) {
      element.hidden = true;
      return;
    }
    const origin = container.getBoundingClientRect();
    element.hidden = false;
    element.style.translate = `${rect.left - origin.left}px ${rect.top - origin.top}px`;
    element.style.blockSize = `${rect.height}px`;
    // Stay solid right after a move, then blink again from the start.
    for (const animation of element.getAnimations()) animation.currentTime = 0;
  };

  const reveal = () => {
    if (element.hidden) return false;
    element.scrollIntoView({ block: "nearest", inline: "nearest" });
    return true;
  };

  return { update, reveal, destroy: () => element.remove() };
};

/** Where the collapsed selection is drawn, or undefined when there is no caret to draw. */
const caretRect = (
  root: HTMLElement,
): { left: number; top: number; height: number } | undefined => {
  const selection = document.getSelection();
  if (
    document.activeElement !== root ||
    selection === null ||
    selection.rangeCount === 0 ||
    !selection.isCollapsed ||
    selection.focusNode === null ||
    !root.contains(selection.focusNode)
  ) {
    return undefined;
  }
  const rect = selection.getRangeAt(0).getClientRects()[0];
  if (rect !== undefined && rect.height > 0) {
    return { left: rect.left, top: rect.top, height: rect.height };
  }
  // No text in the line's flow to measure: the line is empty, or all its
  // text hangs outside it (`- `). Its <br> (see render.ts) is where the text
  // will start; the line itself starts before its indent and padding.
  const node = selection.focusNode;
  const line = (node instanceof Element ? node : node.parentElement)?.closest(`.${LINE_CLASS}`);
  if (line == null) return undefined;
  if (line instanceof HTMLElement && line.dataset["kind"] === "blank") {
    // A blank line is only paragraph-gap tall, and its caret fills it.
    const { left, top, height } = line.getBoundingClientRect();
    return { left, top, height };
  }
  const lineBreak = line.lastChild instanceof HTMLBRElement ? line.lastChild : line;
  const { left, top, height } = lineBreak.getBoundingClientRect();
  // Firefox's <br> is as tall as the line, Chromium's as the font. Text is
  // centred in its line, so centre a caret of the font's height.
  const fontHeight = fontHeightOf(line);
  return { left, top: top + (height - fontHeight) / 2, height: fontHeight };
};

/** How tall the browser draws a caret beside text in `element`'s font. */
const fontHeightOf = (element: Element): number => {
  const context =
    document.createElement("canvas").getContext("2d") ?? panic("no 2d canvas to measure a font");
  context.font = getComputedStyle(element).font;
  const { fontBoundingBoxAscent, fontBoundingBoxDescent } = context.measureText("");
  return fontBoundingBoxAscent + fontBoundingBoxDescent;
};
