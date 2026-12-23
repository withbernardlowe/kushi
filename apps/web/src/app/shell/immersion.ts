import { type RefObject, useCallback, useEffect, useState } from "react";
import { usePhoneLayout } from "./phone-layout.ts";
import { useKeyboardUp } from "./visible-area.ts";

/** How far a finger goes down before it is pulling the page down, not resting on it. */
const PULL = 16;

/**
 * Immersion (沉浸, AppShell in docs/design-system.md): typing in `area`
 * fades the top bar out; moving the mouse brings it back. Whether the
 * sidebar is open does not matter: the sidebar never fades. Also returns a
 * way to bring the top bar back, for focus moving into it.
 *
 * A phone has no mouse: in the phone layout scrolling back up, the keyboard
 * going and `area` losing the focus bring it back too. Scrolling is told by
 * the finger or the wheel, not by where the page is: the page also scrolls
 * by itself to follow the caret, and a short note cannot scroll at all.
 */
export const useImmersion = (
  area: RefObject<HTMLElement | null>,
): readonly [boolean, () => void] => {
  const [immersed, setImmersed] = useState(false);
  const reveal = useCallback(() => setImmersed(false), []);
  const phone = usePhoneLayout();
  const keyboardUp = useKeyboardUp();
  const [wasKeyboardUp, setWasKeyboardUp] = useState(keyboardUp);
  if (wasKeyboardUp !== keyboardUp) {
    setWasKeyboardUp(keyboardUp);
    // Android's keyboard can be put away with the focus staying in the note.
    if (phone && !keyboardUp) setImmersed(false);
  }

  useEffect(() => {
    const element = area.current;
    if (element === null) return undefined;
    // An IME's first key starts a composition before any input.
    const immerse = () => setImmersed(true);
    // Browsers also send mousemove when the page moves under a still mouse
    // (scrolling, layout); only a mouse that moved counts.
    let last: { readonly x: number; readonly y: number } | undefined;
    const onMouseMove = (event: MouseEvent) => {
      const moved = last === undefined || last.x !== event.screenX || last.y !== event.screenY;
      last = { x: event.screenX, y: event.screenY };
      if (moved) setImmersed(false);
    };
    element.addEventListener("beforeinput", immerse);
    element.addEventListener("compositionstart", immerse);
    document.addEventListener("mousemove", onMouseMove);
    return () => {
      element.removeEventListener("beforeinput", immerse);
      element.removeEventListener("compositionstart", immerse);
      document.removeEventListener("mousemove", onMouseMove);
    };
  }, [area]);

  useEffect(() => {
    const element = area.current;
    if (element === null || !phone) return undefined;
    /** The highest the finger was, from where it goes down again. */
    let highest: { readonly x: number; readonly y: number } | undefined;
    const onTouchStart = () => {
      highest = undefined;
    };
    const onTouchMove = (event: TouchEvent) => {
      const finger = event.touches[0];
      // Two fingers zoom.
      if (finger === undefined || event.touches.length > 1) return;
      const { clientX: x, clientY: y } = finger;
      if (highest === undefined || y < highest.y) highest = { x, y };
      const down = y - highest.y;
      if (down > PULL && down > Math.abs(x - highest.x)) reveal();
    };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) reveal();
    };
    element.addEventListener("touchstart", onTouchStart, { passive: true });
    element.addEventListener("touchmove", onTouchMove, { passive: true });
    element.addEventListener("wheel", onWheel, { passive: true });
    element.addEventListener("focusout", reveal);
    return () => {
      element.removeEventListener("touchstart", onTouchStart);
      element.removeEventListener("touchmove", onTouchMove);
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("focusout", reveal);
    };
  }, [area, phone, reveal]);

  return [immersed, reveal];
};
