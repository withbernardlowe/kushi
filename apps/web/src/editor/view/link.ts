import { panic } from "@kushi/core/lib/result/index.ts";
import type { Position } from "@kushi/core/editor/core/index.ts";
import { positionFromDom } from "./dom-position.ts";
import { isCommandKeyOnly } from "./keyboard.ts";
import { EXPANDED_ATTRIBUTE, LINK_CLASS } from "./render.ts";

/**
 * Schemes a link may open. Anything else, such as `javascript:`, opens
 * nothing. `mailto:` is beyond the spec's web links, kept because it only
 * hands an address to the mail app.
 */
const OPENABLE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/** The link of the editor in `root` that `target` is in, if any. */
const linkAt = (root: HTMLElement, target: EventTarget | null): HTMLElement | undefined => {
  const link = target instanceof Element ? target.closest(`.${LINK_CLASS}`) : null;
  return link instanceof HTMLElement && root.contains(link) ? link : undefined;
};

/** Opens the file an internal link names: its `target`, as written, without a heading. */
export type OpenInternalLink = (target: string) => void;

/**
 * Opens a link on Cmd+click (Ctrl+click off Apple platforms): a URL in a new
 * tab, an internal link with `openInternal`. The press is taken over, so the
 * caret does not move and the link stays collapsed. A plain click only places
 * the caret. Returns a function that stops listening.
 */
export const attachLinkOpening = (
  root: HTMLElement,
  openInternal: OpenInternalLink | undefined,
): (() => void) => {
  const onMouseDown = (event: MouseEvent) => {
    if (event.button !== 0 || !isCommandKeyOnly(event)) return;
    const link = linkAt(root, event.target);
    if (link === undefined) return;
    event.preventDefault();
    const target = link.dataset["target"];
    if (target !== undefined) {
      openInternal?.(target);
      return;
    }
    const url = URL.parse(link.dataset["url"] ?? "");
    if (url !== null && OPENABLE_PROTOCOLS.has(url.protocol)) {
      window.open(url.href, "_blank", "noopener,noreferrer");
    }
  };
  root.addEventListener("mousedown", onMouseDown);
  return () => root.removeEventListener("mousedown", onMouseDown);
};

/** How far a finger may slip, in pixels, and still be tapping rather than dragging. */
const TAP_SLOP = 10;

/** How long a finger may stay down and still be tapping: Android's long press starts here, iOS's later. */
const TAP_MS = 400;

/**
 * How recently the page scrolled for a finger put down on it to be stopping
 * it: a page still scrolling after a flick scrolls on every frame.
 */
const SCROLLING_MS = 100;

/**
 * Opens an internal link with `openInternal` when a finger taps it, on any
 * width of window. The tap is taken over, so the editor gets no focus, no
 * caret and no keyboard. It is taken at `touchend`, before the browser makes
 * mouse events of it: iOS places the caret by its own gesture, which only
 * cancelling the touch stops. A tap on a link showing its source is left to
 * the browser, which places the caret in it; so are drags, long presses and
 * touches with more fingers. Returns a function that stops listening.
 */
export const attachLinkTapping = (
  root: HTMLElement,
  openInternal: OpenInternalLink,
): (() => void) => {
  /** The tap in progress on a link, until it turns out to be something else. */
  let tap:
    | { readonly target: string; readonly x: number; readonly y: number; readonly at: number }
    | undefined;
  let scrolledAt = -Infinity;

  const drop = () => {
    tap = undefined;
  };
  const onScroll = () => {
    scrolledAt = performance.now();
  };
  const onTouchStart = (event: TouchEvent) => {
    tap = undefined;
    const [finger] = event.touches;
    if (finger === undefined || event.touches.length > 1) return;
    const at = performance.now();
    if (at - scrolledAt < SCROLLING_MS) return;
    const link = linkAt(root, event.target);
    if (link === undefined || link.hasAttribute(EXPANDED_ATTRIBUTE)) return;
    const target = link.dataset["target"];
    if (target !== undefined) tap = { target, x: finger.clientX, y: finger.clientY, at };
  };
  const onTouchMove = (event: TouchEvent) => {
    const [finger] = event.touches;
    if (tap === undefined || finger === undefined) return;
    if (Math.hypot(finger.clientX - tap.x, finger.clientY - tap.y) > TAP_SLOP) tap = undefined;
  };
  const onTouchEnd = (event: TouchEvent) => {
    const ended = tap;
    tap = undefined;
    // A touch the browser already scrolls with cannot be cancelled.
    if (ended === undefined || !event.cancelable) return;
    if (performance.now() - ended.at >= TAP_MS) return;
    event.preventDefault();
    openInternal(ended.target);
  };

  root.addEventListener("touchstart", onTouchStart, { passive: true });
  root.addEventListener("touchmove", onTouchMove, { passive: true });
  root.addEventListener("touchend", onTouchEnd, { passive: false });
  root.addEventListener("touchcancel", drop);
  root.addEventListener("contextmenu", drop);
  document.addEventListener("scroll", onScroll, { capture: true, passive: true });
  return () => {
    root.removeEventListener("touchstart", onTouchStart);
    root.removeEventListener("touchmove", onTouchMove);
    root.removeEventListener("touchend", onTouchEnd);
    root.removeEventListener("touchcancel", drop);
    root.removeEventListener("contextmenu", drop);
    document.removeEventListener("scroll", onScroll, { capture: true });
  };
};

/** The floating preview of a hovered link: its URL and 編輯 (see editor.css). */
export const LINK_PREVIEW_CLASS = "kushi-link-preview";

/**
 * How long the pointer may be off both the link and its preview before the
 * preview hides: long enough to cross the gap between them. Not a design
 * token: it is a pointer tolerance, never seen as motion, so design-system.md
 * has nothing to say about it.
 */
const HIDE_DELAY_MS = 150;

/** A CSS time, such as `500ms` or `0.5s`, in milliseconds. */
const milliseconds = (time: string): number | undefined => {
  const match = /^(\d*\.?\d+)(m?s)$/.exec(time.trim());
  if (match === null) return undefined;
  const value = Number(match[1]);
  return match[2] === "s" ? value * 1000 : value;
};

/**
 * Shows the LinkPreview: once the mouse has rested on a link for
 * `--duration-hover-delay`, its URL and 編輯 float below it. 編輯 calls
 * `onEdit` with the position at the end of the URL. The preview lives in
 * `layer`, outside the editable `root`, and is for the mouse only: any key
 * or press in the note, or any scroll (which would leave it floating away
 * from its link), hides it. The spec only says when it shows; hiding on
 * these is a choice, so the preview never covers text being typed.
 * Returns a function that stops listening.
 */
export const attachLinkPreview = (
  root: HTMLElement,
  layer: HTMLElement,
  onEdit: (urlEnd: Position) => void,
): (() => void) => {
  const preview = document.createElement("div");
  preview.className = LINK_PREVIEW_CLASS;
  preview.popover = "manual";
  const url = document.createElement("span");
  url.className = `${LINK_PREVIEW_CLASS}-url`;
  const edit = document.createElement("button");
  edit.type = "button";
  edit.textContent = "編輯";
  preview.append(url, edit);
  layer.append(preview);

  /** The link the preview is showing, and where its URL ends. */
  let shown: { readonly link: HTMLElement; readonly urlEnd: Position } | undefined;
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  const hide = () => {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    if (preview.matches(":popover-open")) preview.hidePopover();
    shown = undefined;
  };

  const scheduleHide = () => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, HIDE_DELAY_MS);
  };

  const show = (link: HTMLElement, pointer: { readonly x: number; readonly y: number }) => {
    const line = link.isConnected ? positionFromDom(root, link, 0)?.line : undefined;
    // Below the piece of the link the pointer is on, for a link that wraps.
    const pieces = Array.from(link.getClientRects());
    const piece =
      pieces.find(
        (rect) =>
          rect.left <= pointer.x &&
          pointer.x <= rect.right &&
          rect.top <= pointer.y &&
          pointer.y <= rect.bottom,
      ) ?? pieces[0];
    if (line === undefined || piece === undefined) return;
    const href = link.dataset["url"] ?? "";
    url.textContent = href;
    url.title = href;
    shown = { link, urlEnd: { line, column: Number(link.dataset["urlEnd"]) } };
    preview.showPopover();
    const room = document.documentElement.clientWidth - preview.offsetWidth;
    preview.style.left = `${Math.max(0, Math.min(piece.left, room))}px`;
    preview.style.top = `${piece.bottom}px`;
  };

  /** The link `target` is in, when it is one in this editor that has a URL. */
  const linkOf = (target: EventTarget | null): HTMLElement | undefined => {
    const link = linkAt(root, target);
    return link?.dataset["url"] === undefined ? undefined : link;
  };

  const onPointerOver = (event: PointerEvent) => {
    const link = linkOf(event.target);
    if (link === undefined || event.pointerType !== "mouse" || event.buttons !== 0) return;
    clearTimeout(hideTimer);
    if (shown?.link === link) return;
    clearTimeout(showTimer);
    const pointer = { x: event.clientX, y: event.clientY };
    const delay =
      milliseconds(getComputedStyle(root).getPropertyValue("--duration-hover-delay")) ??
      panic("the --duration-hover-delay token is missing (see tokens.css)");
    showTimer = setTimeout(() => show(link, pointer), delay);
  };
  const onPointerOut = (event: PointerEvent) => {
    const link = linkOf(event.target);
    if (link === undefined) return;
    if (event.relatedTarget instanceof Node && link.contains(event.relatedTarget)) return;
    clearTimeout(showTimer);
    scheduleHide();
  };
  const keepShowing = () => clearTimeout(hideTimer);
  // Pressing 編輯 keeps the editor focused and its selection where it is.
  const onEditPress = (event: MouseEvent) => event.preventDefault();
  const onEditClick = () => {
    const target = shown?.urlEnd;
    hide();
    if (target !== undefined) onEdit(target);
  };

  root.addEventListener("pointerover", onPointerOver);
  root.addEventListener("pointerout", onPointerOut);
  root.addEventListener("keydown", hide);
  root.addEventListener("pointerdown", hide);
  document.addEventListener("scroll", hide, { capture: true, passive: true });
  preview.addEventListener("pointerenter", keepShowing);
  preview.addEventListener("pointerleave", scheduleHide);
  edit.addEventListener("mousedown", onEditPress);
  edit.addEventListener("click", onEditClick);
  return () => {
    hide();
    root.removeEventListener("pointerover", onPointerOver);
    root.removeEventListener("pointerout", onPointerOut);
    root.removeEventListener("keydown", hide);
    root.removeEventListener("pointerdown", hide);
    document.removeEventListener("scroll", hide, { capture: true });
    preview.remove();
  };
};
