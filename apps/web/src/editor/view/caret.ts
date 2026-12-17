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
  // An empty line has no text to measure: use the line itself.
  const node = selection.focusNode;
  const line = (node instanceof Element ? node : node.parentElement)?.closest(`.${LINE_CLASS}`);
  if (line == null) return undefined;
  const lineRect = line.getBoundingClientRect();
  return { left: lineRect.left, top: lineRect.top, height: lineRect.height };
};
