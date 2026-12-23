/**
 * How wide the sidebar is (AppShell in docs/design-system.md): dragged at its
 * edge, kept in localStorage for this device, for every vault alike.
 */
import {
  type ComponentProps,
  createContext,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  use,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { panic } from "@kushi/core/lib/result/index.ts";
import { readSetting, writeSetting } from "../storage/local-settings.ts";

const WIDTH_STORAGE_KEY = "kushi-sidebar-width";

/** All in px. */
const DEFAULT_WIDTH = 240;
const MIN_WIDTH = 200;
const MAX_WIDTH = 480;
/** How far an arrow key moves the edge. */
const KEY_STEP = 16;
/** How far a press moves before it is a drag: less, and it changes no width. */
const SLOP = 3;

/** The stored width; the default when none is stored, it is not one, or storage is unavailable. */
const storedWidth = (): number => {
  const width = Number(readSetting(WIDTH_STORAGE_KEY));
  return width >= MIN_WIDTH && width <= MAX_WIDTH ? width : DEFAULT_WIDTH;
};

const subscribeToWindow = (onChange: () => void) => {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
};

/** The widest the sidebar can be in the window now: at most half of it. */
const widestNow = (): number =>
  Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.floor(window.innerWidth / 2)));

type SidebarWidth = {
  /** As shown: what is kept, or less while the window is too narrow for it. */
  readonly width: number;
  readonly max: number;
  /** Makes it `to` px wide, or as near as it can be, and keeps that. */
  readonly resize: (to: number) => void;
};

const SidebarWidthContext = createContext<SidebarWidth | undefined>(undefined);

/**
 * The element `.app-shell`, which has the sidebar's width in
 * `--sidebar-width`. The width is its state and not the vault shell's, so a
 * drag renders only it and the edge again, not the note list at every move.
 */
export const SidebarWidthShell = (props: ComponentProps<"div">) => {
  const [kept, setKept] = useState(storedWidth);
  const max = useSyncExternalStore(subscribeToWindow, widestNow);
  const width = Math.min(kept, max);
  const resize = (to: number) => {
    const next = Math.round(Math.min(max, Math.max(MIN_WIDTH, to)));
    setKept((was) => {
      // As wide as the window lets it be: more than that may be kept, and stays so.
      if (next === max && was > max) return was;
      writeSetting(WIDTH_STORAGE_KEY, String(next));
      return next;
    });
  };
  const style: CSSProperties & { readonly "--sidebar-width": string } = {
    "--sidebar-width": `${width}px`,
  };
  return (
    <SidebarWidthContext value={{ width, max, resize }}>
      <div {...props} style={style} />
    </SidebarWidthContext>
  );
};

/** The sidebar's edge: dragged, or moved with the keyboard, it changes the width. */
export const SidebarEdge = () => {
  const { width, max, resize } =
    use(SidebarWidthContext) ?? panic("SidebarEdge is outside SidebarWidthShell");
  /** Where the press began, how wide the sidebar was then, and whether it has become a drag. */
  const drag = useRef<{ readonly x: number; readonly width: number; moved: boolean } | undefined>(
    undefined,
  );
  const [dragging, setDragging] = useState(false);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, width, moved: false };
    setDragging(true);
  };
  const onPointerMove = (event: PointerEvent) => {
    const { current } = drag;
    if (current === undefined) return;
    const by = event.clientX - current.x;
    if (Math.abs(by) >= SLOP) current.moved = true;
    if (current.moved) resize(current.width + by);
  };
  const onLostPointerCapture = () => {
    drag.current = undefined;
    setDragging(false);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const to = {
      ArrowLeft: width - KEY_STEP,
      ArrowRight: width + KEY_STEP,
      Home: MIN_WIDTH,
      End: max,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    resize(to);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="側欄寬度"
      aria-valuenow={width}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={max}
      tabIndex={0}
      className="sidebar-edge"
      data-dragging={dragging}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onLostPointerCapture={onLostPointerCapture}
      // The press selects no text and leaves the focus, and so the caret, where it is.
      onMouseDown={(event) => event.preventDefault()}
      onDoubleClick={() => resize(DEFAULT_WIDTH)}
      onKeyDown={onKeyDown}
    />
  );
};
