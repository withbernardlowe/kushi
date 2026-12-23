import { type FocusEvent, useEffect, useRef } from "react";
import { useBackCloses } from "./back-closes.ts";
import { useClickOutside } from "./click-outside.ts";

/** Puts the caret, or what was selected, back in what had the focus. */
type SelectAgain = () => void;

/** How to put back the selection there is now in `element`, which has the focus. */
const selectionIn = (element: HTMLElement): SelectAgain | undefined => {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    const { selectionStart, selectionEnd, selectionDirection } = element;
    // Not a field with a caret: a checkbox, a date.
    if (selectionStart === null) return undefined;
    // Chromium, closing the dialog, gives a field the focus but no caret until it is set.
    return () =>
      element.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
  }
  const selection = getSelection();
  if (!element.isContentEditable || selection === null || selection.rangeCount === 0) {
    return undefined;
  }
  const range = selection.getRangeAt(0).cloneRange();
  const text = element.textContent;
  return () => {
    // Changed meanwhile, from another device say: the range may be anywhere.
    if (element.textContent !== text) return;
    selection.removeAllRanges();
    selection.addRange(range);
  };
};

/**
 * A modal dialog that is one box to type into, called up over whatever the
 * person is doing: the quick switcher, Quick Add. It opens with the focus in
 * the box; Esc, a click outside it and, in the phone layout, the system's
 * back close it, and the focus and the caret go back where they were. Spread
 * `dialogProps` on the dialog and put `box` on the box.
 */
export const useBoxDialog = (
  /** What it is open for: a new value while it is open puts the focus in the box again; undefined while closed. */
  opening: unknown,
  /** It closed, however it did. */
  onClose: () => void,
) => {
  const open = opening !== undefined;
  const dialog = useRef<HTMLDialogElement>(null);
  const box = useRef<HTMLInputElement>(null);
  /** Whether it is being closed by `close`, whose close event then needs nothing more. */
  const closing = useRef(false);
  /** What had the focus before it opened, to give it back. */
  const before = useRef<{
    readonly element: HTMLElement;
    readonly selectAgain: SelectAgain | undefined;
  }>(undefined);

  useEffect(() => {
    const element = dialog.current;
    if (opening === undefined || element === null) return;
    if (!element.open) {
      const { activeElement } = document;
      before.current =
        activeElement instanceof HTMLElement
          ? { element: activeElement, selectAgain: selectionIn(activeElement) }
          : undefined;
      element.showModal();
    }
    // React keeps `autoFocus` to itself, so the dialog would focus its first control.
    box.current?.focus();
  }, [opening]);

  /** Closes it and gives the focus back. */
  const close = () => {
    if (!open) return;
    if (dialog.current?.open === true) {
      closing.current = true;
      dialog.current.close();
    }
    before.current?.element.focus({ preventScroll: true });
    before.current?.selectAgain?.();
    onClose();
  };
  useBackCloses(close, open);
  const outside = useClickOutside(dialog, close);

  return {
    box,
    close,
    dialogProps: {
      ref: dialog,
      ...outside,
      // Esc: `close` again, to give the focus back. The event
      // comes later: after a command that opened it again (快速切換…), it is not for now.
      onClose: () => {
        if (closing.current) closing.current = false;
        else close();
      },
    },
  } as const;
};

/** Spread on a dialog that never leads away from the page, for `onlyAway`. */
export const COMES_BACK = { "data-comes-back": "" } as const;

/**
 * Whether the focus leaves a field only for a dialog that comes back to it
 * (`COMES_BACK`): what ends on leaving the field, as renaming does, goes on then.
 */
export const onlyAway = ({ relatedTarget }: FocusEvent): boolean =>
  relatedTarget instanceof Element && relatedTarget.closest("dialog[data-comes-back]") !== null;
