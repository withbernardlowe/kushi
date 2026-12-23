import { type ReactNode, type RefObject, useEffect, useRef } from "react";
import { useBackCloses } from "./back-closes.ts";
import { usePhoneLayout } from "./phone-layout.ts";

/**
 * A `<dialog>` shown modal as it mounts (Dialog in docs/design-system.md):
 * put `dialog` on it. `end` closes it and runs `then`, once: closing fires
 * `close`, which may end it too. In the phone
 * layout the system's back closes it too.
 */
export const useModalDialog = () => {
  const dialog = useRef<HTMLDialogElement>(null);
  const ended = useRef(false);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useBackClosesDialog(dialog);

  const end = (then: () => void) => {
    if (ended.current) return;
    ended.current = true;
    dialog.current?.close();
    then();
  };

  return { dialog, end };
};

/**
 * Has the system's back close `dialog`, as Esc does, in the phone layout
 * while it is `open`; a computer's back leaves the page, as it always has.
 */
export const useBackClosesDialog = (
  dialog: RefObject<HTMLDialogElement | null>,
  open = true,
): void => {
  const phone = usePhoneLayout();
  useBackCloses(() => dialog.current?.close(), open && phone);
};

/** A warning inside a dialog, before what it says: the warn icon, then the words. */
export const DialogWarning = (props: { readonly children: ReactNode }) => (
  <div className="dialog-warning">
    <WarnIcon />
    <div className="dialog-warning-text">{props.children}</div>
  </div>
);

/** ⚠: a triangle with a mark, 16px, 1.5 stroke with round caps, the warn colour. */
const WarnIcon = () => (
  <svg
    className="dialog-warning-icon"
    viewBox="0 0 16 16"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M8 2.25 14.25 13.5H1.75z" />
    <path d="M8 6.5v3M8 11.6v.05" />
  </svg>
);
