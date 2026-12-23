import { useLayoutEffect, useSyncExternalStore } from "react";
import { onTouchScreen } from "./touch-screen.ts";

/** Less than any phone's keyboard, more than a browser's own bars coming and going. */
const KEYBOARD_AT_LEAST = 120;

const listeners = new Set<() => void>();
let keyboardUp = false;

/** Whether what has the focus is typed in, so that a phone shows its keyboard for it. */
const isTyping = (): boolean => {
  const focused = document.activeElement;
  return (
    (focused instanceof HTMLElement && focused.isContentEditable) ||
    focused instanceof HTMLInputElement ||
    focused instanceof HTMLTextAreaElement
  );
};

/** Whether the page is zoomed in, with two fingers or on a trackpad. */
export const zoomedIn = (viewport: VisualViewport): boolean => viewport.scale > 1.01;

/**
 * Keeps `--visible-height` and `--visible-top` (tokens.css) at the part of
 * the window that can be seen, above a phone's keyboard, for CSS to lay out
 * in: how high it is, and how far below the window's top it starts. A
 * browser either makes the whole window smaller for the keyboard (Android's
 * may) or only its visual viewport, which iPhone also moves down to what is
 * typed in; the visual viewport tells of both. Zoomed in with two fingers,
 * the page is laid out as it was: what is seen then is not for the layout.
 *
 * Also has `data-keyboard="up"` on the root while a keyboard is up. No
 * browser tells of it everywhere (Safari has no VirtualKeyboard API), so it
 * is up when something typed in has the focus and what can be seen lost
 * the height of one. A computer's window made lower is not: without a
 * finger, only the visual viewport losing it counts.
 */
export const useVisibleArea = (): void => {
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (viewport === null) return undefined;
    const root = document.documentElement;
    /** The most that could be seen in a window this wide: with no keyboard. */
    let tallest = { width: 0, height: 0 };
    const update = () => {
      const zoomed = zoomedIn(viewport);
      const height = viewport.height * viewport.scale;
      root.style.setProperty("--visible-height", `${height}px`);
      root.style.setProperty("--visible-top", zoomed ? "0px" : `${viewport.offsetTop}px`);
      if (tallest.width !== innerWidth) tallest = { width: innerWidth, height: 0 };
      tallest.height = Math.max(tallest.height, height, root.clientHeight);
      const full = onTouchScreen() ? tallest.height : root.clientHeight;
      keyboardUp = isTyping() && full - height > KEYBOARD_AT_LEAST;
      if (keyboardUp) root.dataset["keyboard"] = "up";
      else delete root.dataset["keyboard"];
    };
    const onChange = () => {
      update();
      for (const listener of listeners) listener();
    };
    update();
    viewport.addEventListener("resize", onChange);
    viewport.addEventListener("scroll", onChange);
    return () => {
      viewport.removeEventListener("resize", onChange);
      viewport.removeEventListener("scroll", onChange);
      root.style.removeProperty("--visible-height");
      root.style.removeProperty("--visible-top");
      delete root.dataset["keyboard"];
      keyboardUp = false;
    };
  }, []);
};

/** Calls `listener` each time the visible area changed, once the CSS variables have it. */
export const onVisibleAreaChange = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Whether a phone's keyboard is up; renders again as it comes and goes. */
export const useKeyboardUp = (): boolean =>
  useSyncExternalStore(onVisibleAreaChange, () => keyboardUp);
