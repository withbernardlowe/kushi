import { isComposition } from "@kushi/core/core/keyboard/index.ts";
import type { EditIntent, Position, Selection } from "@kushi/core/editor/core/index.ts";
import {
  HANGING_ATTRIBUTE,
  LINE_CLASS,
  positionFromDom,
  withoutHiddenEnds,
} from "./dom-position.ts";
import { isShortcut, platform } from "./keyboard.ts";

/**
 * A caret move the editor may make itself: one character left or right, or
 * to the start of the line (Home, or Cmd+Left on Apple platforms).
 */
export type Motion = "left" | "right" | "lineStart" | "up";

/** Undo or redo: which way to move through the undo steps. */
export type HistoryMove = "undo" | "redo";

/**
 * The input layer: turns browser events into edit intents and nothing
 * else. It never changes the model or the DOM itself, so it can be swapped
 * for one built on the EditContext API without touching the rest of the view.
 */
export type InputHandlers = {
  /**
   * An intent to apply. `range` is set when the browser says exactly what it
   * will change (for example Ctrl+Backspace deleting a word); otherwise the
   * intent applies to the current selection.
   */
  readonly onEditIntent: (intent: EditIntent, range: Selection | undefined) => void;
  /**
   * The browser moved the selection on its own (arrow keys, Home/End, mouse),
   * or, during a composition, as the composed text changed. `vertical` is
   * true when a key that moves by rows did it: the browser then remembers
   * the column to come back to, until the selection is set for it.
   */
  readonly onSelectionChange: (vertical: boolean) => void;
  /**
   * The left button went down on the note's text, before the browser moves
   * the selection there: what the pointer is on must not move until
   * `onPressEnd`, or the selection would follow the text instead.
   */
  readonly onPressStart: () => void;
  /** The button of `onPressStart` was released. */
  readonly onPressEnd: () => void;
  /** An IME composition started; until it ends the browser edits the DOM itself. */
  readonly onCompositionStart: () => void;
  /** The composition ended, committed or cancelled; the DOM holds its result. */
  readonly onCompositionEnd: () => void;
  /** The raw text of the selection, for copy and cut. */
  readonly selectedText: () => string;
  /**
   * Select All. The browser's own skips text it does not show, such as a
   * heading's hidden `#`s, so the editor selects the whole note itself.
   */
  readonly onSelectAll: () => void;
  /**
   * Whether Tab and Shift+Tab are the editor's here (they change a list
   * item's indent); when not, the browser moves the focus as usual.
   */
  readonly indentsItems: () => boolean;
  /**
   * A key that moves the caret, or with `extend` the selection's focus.
   * Returns true when the editor moved it; otherwise the browser does.
   */
  readonly onMotion: (motion: Motion, extend: boolean) => boolean;
  /**
   * The pointer pressed the marker drawn for hidden hanging text, such as a
   * heading's level marker or a task's box; `position` is the end of that
   * text. With
   * `extend` (Shift held) the selection's focus moves there.
   */
  readonly onMarkerPress: (position: Position, extend: boolean) => void;
  /**
   * While the mouse drags a selection, the pointer went past the outer edge
   * of hanging text on the row it hangs on. The browser only finds the start
   * of the line's text there, not the hanging text, so the editor moves the
   * focus to `position`, the start of the hanging text.
   */
  readonly onDragPastHanging: (position: Position) => void;
  /**
   * Undo or redo, from the keyboard or the browser's menus. The browser's
   * own history is never used: every edit is the editor's.
   */
  readonly onHistory: (move: HistoryMove) => void;
};

/** The intent for a `beforeinput` input type, or undefined to ignore the event. */
export const editIntentForInput = (
  inputType: string,
  text: string | undefined,
): EditIntent | undefined => {
  switch (inputType) {
    case "insertText":
    case "insertReplacementText":
    case "insertFromYank":
      return text === undefined || text === "" ? undefined : { _tag: "InsertText", text };
    case "insertFromPaste":
      return text === undefined || text === "" ? undefined : { _tag: "Paste", text };
    case "insertParagraph":
      // Enter.
      return { _tag: "InsertLineBreak" };
    case "insertLineBreak":
      // Shift+Enter.
      return { _tag: "InsertBreakInItem" };
    case "deleteContentBackward":
      return { _tag: "DeleteBackward" };
    case "deleteContentForward":
      return { _tag: "DeleteForward" };
    case "insertFromDrop":
    case "deleteByDrag":
      // Drag and drop is not supported yet: moving text with the mouse does nothing.
      return undefined;
    default:
      // Word and line deletions, cut: delete what the browser targets.
      return inputType.startsWith("delete") ? { _tag: "DeleteSelection" } : undefined;
  }
};

/** Text an input event carries, from `data` or, for paste and drop, its plain text. */
const textOf = (event: InputEvent): string | undefined =>
  event.data ?? event.dataTransfer?.getData("text/plain") ?? undefined;

/**
 * Whether the event says it belongs to an IME composition (see
 * docs/agents/editor-input.md): a key an IME swallowed has keyCode 229.
 */
export const isCompositionEvent = (event: InputEvent | KeyboardEvent): boolean =>
  isComposition({
    isComposing: event.isComposing,
    keyCode: "keyCode" in event ? event.keyCode : 0,
  });

/** Whether the event belongs to an IME composition, by its own say or the composition in progress. */
const isComposing = (event: InputEvent | KeyboardEvent, composing: boolean): boolean =>
  composing || isCompositionEvent(event);

/** The undo or redo a key press asks for, by the shortcuts of the two commands. */
const historyMoveOf = (event: KeyboardEvent): HistoryMove | undefined =>
  isShortcut("undo", event) ? "undo" : isShortcut("redo", event) ? "redo" : undefined;

/** The undo or redo a `beforeinput` input type asks for, from the browser's menus. */
const historyMoveForInput = (inputType: string): HistoryMove | undefined => {
  if (inputType === "historyUndo") return "undo";
  return inputType === "historyRedo" ? "redo" : undefined;
};

/** Whether a key press is Tab or Shift+Tab, with no other modifier. */
const isTab = (event: KeyboardEvent): boolean =>
  event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey;

/** The caret move a key press asks for, or undefined when it is not one the editor makes. */
const motionOf = (event: KeyboardEvent): { motion: Motion; extend: boolean } | undefined => {
  if (event.altKey || event.ctrlKey) return undefined;
  const extend = event.shiftKey;
  if (event.metaKey) {
    return platform() === "apple" && event.key === "ArrowLeft"
      ? { motion: "lineStart", extend }
      : undefined;
  }
  switch (event.key) {
    case "ArrowLeft":
      return { motion: "left", extend };
    case "ArrowRight":
      return { motion: "right", extend };
    case "Home":
      return { motion: "lineStart", extend };
    case "ArrowUp":
      return { motion: "up", extend };
    default:
      return undefined;
  }
};

/** The keys that move the caret by rows. */
const VERTICAL_KEYS: ReadonlySet<string> = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown"]);

/**
 * Hidden hanging text is never hit by the pointer itself: a press on it is a
 * press on the marker drawn in its place (generated content of the element).
 */
const pressedMarker = (event: MouseEvent): Element | undefined => {
  const target = event.target;
  return target instanceof Element &&
    target.hasAttribute(HANGING_ATTRIBUTE) &&
    getComputedStyle(target).visibility === "hidden"
    ? target
    : undefined;
};

/**
 * The start of the hanging text the pointer at `x`, `y` is past, on the line
 * where the DOM selection's focus is: of the line's hanging elements whose
 * outer (left) edge the pointer is left of, the nearest one, on the row it
 * hangs on or above it. A line can hang several, each at its own place (a
 * nested quote's `>`s), and the one nearest the pointer is where the
 * selection reaches. Undefined anywhere else.
 */
const hangingStartPast = (root: HTMLElement, x: number, y: number): Position | undefined => {
  const focus = document.getSelection()?.focusNode ?? null;
  if (focus === null || !root.contains(focus)) return undefined;
  const element = focus instanceof Element ? focus : focus.parentElement;
  const line = element?.closest(`.${LINE_CLASS}`) ?? null;
  if (line === null) return undefined;
  let nearest: { element: Element; box: DOMRect } | undefined;
  for (const hanging of line.querySelectorAll(`[${HANGING_ATTRIBUTE}]`)) {
    const box = hanging.getBoundingClientRect();
    if (x < box.left && (nearest === undefined || box.left < nearest.box.left)) {
      nearest = { element: hanging, box };
    }
  }
  if (nearest === undefined || y >= nearest.box.bottom) return undefined;
  return positionFromDom(root, nearest.element, 0);
};

/**
 * Listens to `root` and reports edit intents and selection changes. During a
 * composition the browser edits the DOM itself and nothing is reported.
 * Returns a function that stops listening.
 */
export const attachInput = (root: HTMLElement, handlers: InputHandlers): (() => void) => {
  let composing = false;
  /** Where the pointer is while the left button drags a selection that began in the editor. */
  let drag: { x: number; y: number } | undefined;
  /** Whether the last key or press was a key that moves by rows. */
  let vertical = false;

  const endDrag = () => {
    if (drag === undefined) return;
    drag = undefined;
    handlers.onPressEnd();
  };

  const onBeforeInput = (event: InputEvent) => {
    // Chrome cannot cancel beforeinput during composition; let the IME work.
    if (isComposing(event, composing)) return;
    event.preventDefault();
    const move = historyMoveForInput(event.inputType);
    if (move !== undefined) {
      handlers.onHistory(move);
      return;
    }
    const intent = editIntentForInput(event.inputType, textOf(event));
    if (intent === undefined) return;
    handlers.onEditIntent(intent, targetRange(root, event, intent));
  };

  const onCompositionStart = () => {
    composing = true;
    handlers.onCompositionStart();
  };
  const onCompositionEnd = () => {
    composing = false;
    handlers.onCompositionEnd();
  };

  /** Moves the focus to hanging text's start when a drag has gone past it. */
  const followDrag = () => {
    if (composing || drag === undefined) return;
    const start = hangingStartPast(root, drag.x, drag.y);
    if (start !== undefined) handlers.onDragPastHanging(start);
  };

  const onSelectionChange = () => {
    handlers.onSelectionChange(vertical);
    followDrag();
  };

  // A move that leaves the browser's selection as it was fires no
  // selectionchange (the browser finds the same start of text again), so
  // every move is followed once the browser has updated the selection.
  let frame: number | undefined;
  const onMouseMove = (event: MouseEvent) => {
    if (drag === undefined) return;
    // The button can be released outside the window, where no mouseup reaches us.
    if ((event.buttons & 1) === 0) {
      endDrag();
      return;
    }
    drag = { x: event.clientX, y: event.clientY };
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      followDrag();
    });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    vertical = VERTICAL_KEYS.has(event.key);
    if (isComposing(event, composing)) return;
    if (isShortcut("selectAll", event)) {
      event.preventDefault();
      handlers.onSelectAll();
      return;
    }
    const move = historyMoveOf(event);
    if (move !== undefined) {
      event.preventDefault();
      handlers.onHistory(move);
      return;
    }
    if (isTab(event) && handlers.indentsItems()) {
      event.preventDefault();
      handlers.onEditIntent({ _tag: event.shiftKey ? "OutdentItem" : "IndentItem" }, undefined);
      return;
    }
    const motion = motionOf(event);
    if (motion !== undefined && handlers.onMotion(motion.motion, motion.extend)) {
      event.preventDefault();
    }
  };

  const onMouseDown = (event: MouseEvent) => {
    vertical = false;
    if (composing || event.button !== 0) return;
    const marker = pressedMarker(event);
    if (marker === undefined) {
      drag = { x: event.clientX, y: event.clientY };
      handlers.onPressStart();
      return;
    }
    const position = positionFromDom(root, marker, marker.childNodes.length);
    if (position === undefined) return;
    event.preventDefault();
    handlers.onMarkerPress(position, event.shiftKey);
  };

  // Copy and cut write the raw Markdown, symbols included, as plain text only.
  const onCopy = (event: ClipboardEvent) => {
    if (composing || event.clipboardData === null) return;
    event.preventDefault();
    event.clipboardData.setData("text/plain", handlers.selectedText());
  };
  const onCut = (event: ClipboardEvent) => {
    onCopy(event);
    if (event.defaultPrevented) handlers.onEditIntent({ _tag: "DeleteSelection" }, undefined);
  };
  // Drag and drop is not supported yet: text can neither be dragged out nor dropped in.
  const onDrag = (event: DragEvent) => event.preventDefault();
  // Paste only ever reads text/plain, so formatting from other apps stays out.
  const onPaste = (event: ClipboardEvent) => {
    if (composing || event.clipboardData === null) return;
    event.preventDefault();
    const intent = editIntentForInput("insertFromPaste", event.clipboardData.getData("text/plain"));
    if (intent !== undefined) handlers.onEditIntent(intent, undefined);
  };

  root.addEventListener("beforeinput", onBeforeInput);
  root.addEventListener("keydown", onKeyDown);
  root.addEventListener("mousedown", onMouseDown);
  root.addEventListener("compositionstart", onCompositionStart);
  root.addEventListener("compositionend", onCompositionEnd);
  root.addEventListener("copy", onCopy);
  root.addEventListener("cut", onCut);
  root.addEventListener("paste", onPaste);
  root.addEventListener("dragstart", onDrag);
  root.addEventListener("drop", onDrag);
  document.addEventListener("selectionchange", onSelectionChange);
  document.addEventListener("mousemove", onMouseMove);
  document.addEventListener("mouseup", endDrag);
  return () => {
    root.removeEventListener("beforeinput", onBeforeInput);
    root.removeEventListener("keydown", onKeyDown);
    root.removeEventListener("mousedown", onMouseDown);
    root.removeEventListener("compositionstart", onCompositionStart);
    root.removeEventListener("compositionend", onCompositionEnd);
    root.removeEventListener("copy", onCopy);
    root.removeEventListener("cut", onCut);
    root.removeEventListener("paste", onPaste);
    root.removeEventListener("dragstart", onDrag);
    root.removeEventListener("drop", onDrag);
    document.removeEventListener("selectionchange", onSelectionChange);
    document.removeEventListener("mousemove", onMouseMove);
    document.removeEventListener("mouseup", endDrag);
    if (frame !== undefined) cancelAnimationFrame(frame);
  };
};

/** The range a selection-deleting intent targets, when the browser names one. */
const targetRange = (
  root: HTMLElement,
  event: InputEvent,
  intent: EditIntent,
): Selection | undefined => {
  if (intent._tag !== "DeleteSelection") return undefined;
  const [range] = event.getTargetRanges();
  if (range === undefined) return undefined;
  const anchor = positionFromDom(root, range.startContainer, range.startOffset);
  const focus = positionFromDom(root, range.endContainer, range.endOffset);
  if (anchor === undefined || focus === undefined) return undefined;
  const { start, end } = withoutHiddenEnds(root, anchor, focus);
  return { anchor: start, focus: end };
};
