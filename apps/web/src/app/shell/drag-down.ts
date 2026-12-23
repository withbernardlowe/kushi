import { type MouseEvent, type PointerEvent, useEffect, useEffectEvent, useRef } from "react";

/** How far a press moves before it is a drag and no longer a tap, in px. */
const SLOP = 6;
/** Let go further down than this share of the sheet's height, it closes. */
const FAR_ENOUGH = 1 / 3;
/** Let go while moving down at least this fast, in px per ms, it closes too: a flick. */
const FLICK = 0.5;

/** A press on the sheet, and once it moves down, the drag. */
type Press = {
  readonly x: number;
  readonly y: number;
  /** Where the sheet began to follow, once it does. */
  from?: number;
  /** The last move, and how fast it was. */
  last: { readonly y: number; readonly at: number };
  speed: number;
};

/**
 * Dragging a Bottom Sheet down to close it (docs/design-system.md): the
 * sheet follows the finger or the mouse from anywhere on it, and closes when
 * it is let go far enough down or in a flick; otherwise it goes back. Only
 * what is typed in keeps its own drags. Over
 * what scrolls, a finger scrolls first and drags only from the very top.
 * Put `sheet` and `handlers` on the sheet, `scroller` on what scrolls in it.
 */
export const useDragDown = <Sheet extends HTMLElement>(options: {
  readonly onDraggedAway: () => void;
}) => {
  const sheet = useRef<Sheet>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const press = useRef<Press | undefined>(undefined);
  /** A drag just ended: the click the mouse still makes of it chooses nothing. */
  const dragged = useRef(false);

  const start = (target: EventTarget | null, x: number, y: number, at: number) => {
    dragged.current = false;
    // In what is typed in, a drag moves the caret or selects.
    if (target instanceof Element && target.matches("input, textarea")) return;
    press.current = { x, y, last: { y, at }, speed: 0 };
  };

  /** Follows a move; whether it is the sheet's, not a scroll or still a tap. */
  const move = (x: number, y: number, at: number): boolean => {
    const { current } = press;
    if (current === undefined || sheet.current === null) return false;
    if (current.from === undefined) {
      const down = y - current.y;
      if (Math.hypot(x - current.x, down) < SLOP) return false;
      if (down <= Math.abs(x - current.x) || (scroller.current?.scrollTop ?? 0) > 0) {
        // Sideways, up, or over something scrolled down: not a drag, however it goes on.
        press.current = undefined;
        return false;
      }
      current.from = current.y;
      dragged.current = true;
      sheet.current.dataset["dragging"] = "";
    }
    const elapsed = at - current.last.at;
    if (elapsed > 0) current.speed = (y - current.last.y) / elapsed;
    current.last = { y, at };
    sheet.current.style.translate = `0 ${Math.max(0, y - current.from)}px`;
    return true;
  };

  /** Lets go; `closing` false puts the sheet back wherever it is. */
  const end = (closing = true) => {
    const { current } = press;
    press.current = undefined;
    if (current?.from === undefined || sheet.current === null) return;
    const far = current.last.y - current.from > sheet.current.offsetHeight * FAR_ENOUGH;
    delete sheet.current.dataset["dragging"];
    if (closing && (far || current.speed > FLICK)) options.onDraggedAway();
    else sheet.current.style.translate = "";
  };

  // A finger's moves are touch events: unlike pointer events they can still
  // take over from scrolling once it is known which way the finger goes, in
  // Safari too. Not React's, which are passive and cannot.
  const onTouchStart = useEffectEvent((event: TouchEvent) => {
    const [touch, another] = event.touches;
    if (touch === undefined || another !== undefined) end(false);
    else start(event.target, touch.clientX, touch.clientY, event.timeStamp);
  });
  const onTouchMove = useEffectEvent((event: TouchEvent) => {
    const [touch] = event.touches;
    if (touch === undefined || !event.cancelable) return;
    if (move(touch.clientX, touch.clientY, event.timeStamp)) event.preventDefault();
  });
  const onTouchEnd = useEffectEvent(() => end());
  const onTouchCancel = useEffectEvent(() => end(false));
  useEffect(() => {
    const element = sheet.current;
    if (element === null) return undefined;
    const listeners = new AbortController();
    const { signal } = listeners;
    element.addEventListener("touchstart", (event) => onTouchStart(event), {
      signal,
      passive: true,
    });
    element.addEventListener("touchmove", (event) => onTouchMove(event), {
      signal,
      passive: false,
    });
    element.addEventListener("touchend", () => onTouchEnd(), { signal });
    element.addEventListener("touchcancel", () => onTouchCancel(), { signal });
    return () => listeners.abort();
  }, []);

  const handlers = {
    onPointerDown: (event: PointerEvent) => {
      if (event.pointerType === "mouse" && event.button === 0) {
        start(event.target, event.clientX, event.clientY, event.timeStamp);
      }
    },
    onPointerMove: (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      // The mouse keeps the sheet when it leaves it; only once it drags, or a click would lose its item.
      if (move(event.clientX, event.clientY, event.timeStamp)) {
        sheet.current?.setPointerCapture(event.pointerId);
      }
    },
    onPointerUp: (event: PointerEvent) => {
      if (event.pointerType === "mouse") end();
    },
    onPointerCancel: (event: PointerEvent) => {
      if (event.pointerType === "mouse") end(false);
    },
    onClickCapture: (event: MouseEvent) => {
      if (!dragged.current) return;
      dragged.current = false;
      event.stopPropagation();
      event.preventDefault();
    },
  };
  return { sheet, scroller, handlers };
};
