import { type CompositionEvent, type KeyboardEvent, useRef } from "react";
import { isCompositionEvent } from "../../editor/view/index.ts";

/**
 * For a box whose Enter or arrows do something: whether an input method is
 * composing in it, whose keys pick its candidates and do nothing else.
 * Spread `compositionProps` on the box.
 */
export const useComposition = (
  /** A composition ended, the box now holding `value`. */
  onEnd?: (value: string) => void,
) => {
  const composing = useRef(false);
  return {
    /** Whether a composition is in progress. */
    isComposing: () => composing.current,
    /** Whether a key is the input method's, the one Safari sends once the composition is over too. */
    isInputMethodKey: (event: KeyboardEvent) =>
      composing.current || isCompositionEvent(event.nativeEvent),
    compositionProps: {
      onCompositionStart: () => {
        composing.current = true;
      },
      onCompositionEnd: (event: CompositionEvent<HTMLInputElement>) => {
        composing.current = false;
        onEnd?.(event.currentTarget.value);
      },
    },
  } as const;
};
