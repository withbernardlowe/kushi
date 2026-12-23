import { type MouseEvent, type PointerEvent, type RefObject, useRef } from "react";

/**
 * Has a click outside a modal `dialog`, on its backdrop, run `close`: spread
 * the handlers on the dialog. Not `closedby="any"`: Safari does not have it.
 * A press inside let go outside, as when selecting text, is not one.
 */
export const useClickOutside = (dialog: RefObject<HTMLDialogElement | null>, close: () => void) => {
  /** Whether the press the next click comes from was outside. */
  const pressedOutside = useRef(false);

  const isOutside = (event: MouseEvent | PointerEvent): boolean => {
    // The backdrop's events are the dialog's own.
    if (event.target !== dialog.current) return false;
    const { left, right, top, bottom } = dialog.current.getBoundingClientRect();
    const { clientX: x, clientY: y } = event;
    return x < left || x > right || y < top || y > bottom;
  };

  return {
    onPointerDown: (event: PointerEvent) => {
      pressedOutside.current = isOutside(event);
    },
    onClick: (event: MouseEvent) => {
      if (pressedOutside.current && isOutside(event)) close();
    },
  };
};
