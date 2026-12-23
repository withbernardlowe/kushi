import { type ReactNode, type RefObject, useEffectEvent, useLayoutEffect } from "react";
import { useBackCloses } from "./back-closes.ts";
import { useClickOutside } from "./click-outside.ts";
import { useDragDown } from "./drag-down.ts";

/** What is in the sheet: rendered apart, so that `close` is handed on, not run, while rendering. */
const Contents = (props: {
  readonly close: () => void;
  readonly children: (close: () => void) => ReactNode;
}) => props.children(props.close);

/**
 * A Bottom Sheet (底部面板, docs/design-system.md): a modal dialog at the
 * bottom of the phone layout's window. It is open for as long as it is
 * rendered. Dragging it down, a tap outside, Esc and the system's back close
 * it, and the focus goes back to `opener`. What is in it scrolls when it is
 * too tall, inside the element right around `children`.
 */
export const BottomSheet = (props: {
  /** The sheet's accessible name. */
  readonly label: string;
  /** What it is about, in one quiet line at the top: the note's name, say. */
  readonly title?: ReactNode;
  /** The button that opened it. */
  readonly opener: RefObject<HTMLElement | null>;
  /** What in it has the focus as it opens; the first thing that can, when left out. */
  readonly focusOn?: () => HTMLElement | null;
  /** It is closed: render it no more. */
  readonly onClose: () => void;
  /**
   * What is in it. `close` closes the sheet there and then, the focus back
   * on `opener`: call it before doing what was chosen, since nothing outside
   * the sheet can take the focus while it is open.
   */
  readonly children: (close: () => void) => ReactNode;
}) => {
  const { opener } = props;
  const focusFirst = useEffectEvent(() => props.focusOn?.()?.focus());

  const {
    sheet: dialog,
    scroller,
    handlers,
  } = useDragDown<HTMLDialogElement>({ onDraggedAway: () => close() });
  const close = () => {
    if (dialog.current?.open !== true) return;
    dialog.current.close();
    // Not left to the dialog: Safari does not focus a button that is tapped,
    // so what had the focus before may be the editor.
    opener.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    const element = dialog.current;
    if (element === null) return undefined;
    element.showModal();
    focusFirst();
    return () => element.close();
  }, [dialog]);
  useBackCloses(close);

  const outside = useClickOutside(dialog, close);

  return (
    <dialog
      ref={dialog}
      className="bottom-sheet"
      aria-label={props.label}
      {...handlers}
      onPointerDown={(event) => {
        outside.onPointerDown(event);
        handlers.onPointerDown(event);
      }}
      onClick={outside.onClick}
      onClose={() => {
        // Closed and shown again before the event came: strict mode's second mount.
        if (dialog.current?.open !== true) props.onClose();
      }}
    >
      <div className="bottom-sheet-head">
        <div className="bottom-sheet-grip" />
        {props.title !== undefined && <p className="bottom-sheet-title">{props.title}</p>}
      </div>
      <div ref={scroller} className="bottom-sheet-body">
        <Contents close={close}>{props.children}</Contents>
      </div>
    </dialog>
  );
};
