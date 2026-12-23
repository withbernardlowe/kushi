import { type FocusEvent, type KeyboardEvent, useRef } from "react";
import { isCompositionEvent } from "../../editor/view/index.ts";
import { onlyAway } from "./box-dialog.ts";

/** How a box something is renamed in, in its own place, is left. */
export type BoxLeft = "enter" | "escape" | "blur";

/**
 * The keys of a box that shows in the place of what it renames: spread
 * `boxProps` on it. Enter, Esc and leaving it each end the renaming; those
 * of an input method, which pick a candidate or drop one, do not. It ends
 * once only: what Enter or Esc take away may be blurred by that too. Quick
 * Add over it (`onlyAway`) does not end it.
 */
export const useInPlaceBox = (options: {
  /** Whether Enter may end it now; it may when left out. */
  readonly canEnter?: boolean;
  /** It ended. Giving false, it did not after all: the box stays, and can end again. */
  readonly onEnd: (how: BoxLeft) => void | boolean | Promise<boolean>;
}) => {
  const { canEnter = true, onEnd } = options;
  const ended = useRef(false);
  const end = (how: BoxLeft) => {
    if (ended.current) return;
    ended.current = true;
    const kept = onEnd(how);
    if (kept === false) ended.current = false;
    else if (kept instanceof Promise) {
      void kept.then((done) => {
        if (!done) ended.current = false;
      });
    }
  };
  return {
    /** Whether it has ended. */
    ended,
    boxProps: {
      onKeyDown: (event: KeyboardEvent) => {
        if (isCompositionEvent(event.nativeEvent)) return;
        if (event.key === "Enter") {
          event.preventDefault();
          if (canEnter) end("enter");
        } else if (event.key === "Escape") {
          event.preventDefault();
          end("escape");
        }
      },
      onBlur: (event: FocusEvent) => {
        if (!onlyAway(event)) end("blur");
      },
    },
  } as const;
};
