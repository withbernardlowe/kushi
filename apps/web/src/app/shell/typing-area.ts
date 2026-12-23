import type { TypingArea } from "../../editor/view/index.ts";
import { inPhoneLayout } from "./phone-layout.ts";
import { onTouchScreen } from "./touch-screen.ts";
import { onVisibleAreaChange, zoomedIn } from "./visible-area.ts";

/** What floats over the bottom of the note: notices and the update bar. */
const floating = () => document.querySelectorAll(".notice-area, .update-bar");

/** Where `element` starts to cover the note; nowhere while it is empty or hidden. */
const topOf = (element: Element): number => {
  const { top, height } = element.getBoundingClientRect();
  return height > 0 && getComputedStyle(element).visibility === "visible" ? top : Infinity;
};

/**
 * Whether the note is typed in with a phone's keyboard: in the phone layout,
 * or with a finger (a tablet, a phone on its side).
 */
const onPhoneKeyboard = (): boolean => inPhoneLayout() || onTouchScreen();

/**
 * The part of the window a note is typed in (`TypingArea` of the editor):
 * under the top bar, above a phone's keyboard and what floats over the note
 * there. On a computer, the page stays put for the mouse.
 */
export const typingArea: TypingArea = {
  now: () => {
    const viewport = window.visualViewport;
    if (viewport === null) return undefined;
    const bar = document.querySelector(".top-bar")?.getBoundingClientRect();
    return {
      top: Math.max(viewport.offsetTop, bar?.bottom ?? 0),
      bottom: Math.min(viewport.offsetTop + viewport.height, ...Array.from(floating(), topOf)),
    };
  },
  followsPress: onPhoneKeyboard,
  onChange: (listener) => {
    const stop = onVisibleAreaChange(() => {
      // Zoomed in on a computer's trackpad, the visible area moves because
      // someone looks elsewhere, not because of a keyboard.
      const viewport = window.visualViewport;
      if (onPhoneKeyboard() || viewport === null || !zoomedIn(viewport)) listener();
    });
    const resized = new ResizeObserver(listener);
    for (const element of floating()) resized.observe(element);
    return () => {
      stop();
      resized.disconnect();
    };
  },
};
