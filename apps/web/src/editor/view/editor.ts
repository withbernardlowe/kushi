import "./editor.css";
import { fromPromise, match, unreachable } from "@kushi/core/lib/result/index.ts";
import {
  applyEditIntent,
  caret as caretAt,
  changesText,
  comparePositions,
  codeBlockContent,
  type EditIntent,
  createState,
  editKindOf,
  type EditorState,
  emptyHistory,
  type History,
  type LineChange,
  openingMarkEnd,
  openingMarkLineStart,
  indentsItems,
  isCollapsed,
  lineText,
  type Position,
  positionAfter,
  positionBefore,
  recordEdit,
  redo,
  type Replacement,
  replaceRanges,
  type Selection,
  selectAll,
  selectedText,
  serializeNoteText,
  setSelection,
  stepInHangingText,
  taskBoxOf,
  undo,
} from "@kushi/core/editor/core/index.ts";
import { createCaret, type TypingArea } from "./caret.ts";
import { type Composition, endComposition, startComposition } from "./composition.ts";
import {
  LINE_CLASS,
  lineElementsOf,
  onSameRow,
  outsideHiddenSource,
  readDomSelection,
  touchesHiddenSource,
  writeDomSelection,
} from "./dom-position.ts";
import { attachEmbedImages, type ImageSource } from "./embed-images.ts";
import { attachInput, type HistoryMove, type Motion } from "./input.ts";
import {
  attachLinkOpening,
  attachLinkPreview,
  attachLinkTapping,
  type OpenInternalLink,
} from "./link.ts";
import { attachLinkSuggestions, type LinkFiles } from "./link-suggestions.ts";
import {
  CODE_COPY_CLASS,
  FIGURES_CLASS,
  renderChange,
  renderNote,
  revealFocusInCodeBlock,
  showInlineSource,
  showLineMarks,
} from "./render.ts";

export type EditorView = {
  /** The contenteditable element; it draws the note's lines (see `lineElementsOf`). */
  readonly element: HTMLElement;
  readonly state: () => EditorState;
  /** The note's raw text. */
  readonly text: () => string;
  /** Moves the selection, in the model and on screen. */
  readonly select: (selection: Selection) => void;
  /**
   * Calls `listener` each time the text changes: typing, deleting, pasting,
   * cutting, undo, redo. Not when only the selection moves, and not during a
   * composition, only once it ends. Returns a function that unsubscribes.
   */
  readonly onTextChange: (listener: () => void) => () => void;
  /**
   * Makes the replacements `replacementsFor` gives for the note's text, an
   * edit from outside the editor (links a move rewrote): one undo step of
   * its own, the selection moving with the text around it. Made at once,
   * or during a composition once it ends, on the text as it is then.
   */
  readonly replace: (replacementsFor: (text: string) => readonly Replacement[]) => void;
  readonly focus: () => void;
  /**
   * Whether an IME composition is in progress: the browser is editing the
   * lines it is on, and the model catches up when it ends.
   */
  readonly composing: () => boolean;
  /**
   * Whether the editor draws its selection's source: the lines that show
   * their source and the links and inline marks that are expanded. Not until
   * the selection is first shown (the editor focused, a selection given, an
   * edit made): a note just opened draws every line as rendered, whatever its
   * model selection. Once shown, they follow the selection, focused or not.
   */
  readonly showsSelectionSource: () => boolean;
  /**
   * Whether the mouse button is held on the note's text, placing the caret
   * or dragging a selection. Links and inline marks then stay as they were
   * when it went down, whatever the selection reaches, so the text does not
   * move under the pointer; they follow the selection once it is released.
   */
  readonly pressing: () => boolean;
  /**
   * Resolves once the editor has handled the input given so far: no
   * composition is in progress (one that ended has reached the model), the
   * lines it changed are drawn, and the last selectionchange is handled.
   * Does not wait for embedded images to load or for link suggestions to
   * search. Already settled, it resolves on the next microtask.
   */
  readonly settled: () => Promise<void>;
  readonly destroy: () => void;
};

/** What an editor may be given besides its text. */
export type EditorOptions = {
  /** The vault's files, for the link suggestions; without them `[[` suggests nothing. */
  readonly linkFiles?: LinkFiles;
  /** Where the images the note embeds come from; without it, embeds show no images. */
  readonly images?: ImageSource;
  /**
   * For dev builds: called after each input is handled, with the lines it
   * drew (by the note's numbering), to check them against the model, as
   * `logMismatches` in snapshot.ts does. Passed in rather than imported, so
   * a production build, which passes none, leaves the check out.
   */
  readonly checkAfterInput?: (view: EditorView, lines: readonly number[]) => void;
  /**
   * Called when ↑ (no Shift) is pressed with the caret on the note's first
   * visual row, where the browser would only move it to the row's start:
   * the way out of the editor above it (to the note name). It returns
   * whether it took the caret away; when it did not, or without it, the
   * browser moves the caret as usual.
   */
  readonly onUpFromTop?: () => boolean;
  /**
   * Called when an internal link is opened (Cmd+click, Ctrl+click off Apple
   * platforms, or a finger's tap while its source is hidden), with the file it names as
   * written, without a heading (empty for a heading in the same note).
   * Without it, internal links open nothing.
   */
  readonly onOpenLink?: OpenInternalLink;
  /**
   * The part of the window typing is seen in. The page scrolls to keep the
   * caret in it as it is typed at or moved, and as the area changes; without
   * it, the page stays where it is.
   */
  readonly typingArea?: TypingArea;
};

/** Resolves after the next frame and the tasks queued before it, such as a selectionchange. */
const afterFrame = () =>
  new Promise<"frame">((resolve) =>
    requestAnimationFrame(() => setTimeout(() => resolve("frame"), 0)),
  );

/**
 * Whether an intent types or deletes text at the caret, rather than breaking
 * a line, changing a list item or picking a link suggestion.
 */
const typesText = (intent: EditIntent): boolean => {
  switch (intent._tag) {
    case "InsertText":
    case "Paste":
    case "DeleteBackward":
    case "DeleteForward":
    case "DeleteSelection":
      return true;
    case "InsertLineBreak":
    case "InsertBreakInItem":
    case "IndentItem":
    case "OutdentItem":
    case "ToggleTask":
    case "CompleteLink":
      return false;
    default:
      return unreachable(intent);
  }
};

/** The browser refused to write the clipboard, for example without permission. */
class ClipboardWriteFailed {
  readonly _tag = "ClipboardWriteFailed";
  constructor(readonly cause: unknown) {}
}

/**
 * Mounts an editor for `text` inside `host`. The model is the only source
 * of truth: input becomes edit intents, edit intents change the model, and only the
 * lines an intent touched are redrawn.
 */
export const mountEditor = (
  host: HTMLElement,
  text: string,
  options: EditorOptions = {},
): EditorView => {
  let state = createState(text);
  // While composing, the browser edits the DOM and nothing is redrawn, so
  // the IME's candidate window stays put; the model catches up at the end.
  let composition: Composition | undefined;

  const container = document.createElement("div");
  container.className = "kushi-editor";
  const element = document.createElement("div");
  element.className = "kushi-editor-text";
  element.contentEditable = "true";
  element.spellcheck = false;
  element.role = "textbox";
  element.ariaMultiLine = "true";
  element.translate = false;
  container.append(element);
  host.append(container);
  renderNote(element, state.note);
  const caret = createCaret(container, element, options.typingArea);
  const images =
    options.images === undefined
      ? { sync: () => {}, destroy: () => {} }
      : attachEmbedImages(element, options.images);

  /** Runs the dev check on the lines an input drew, once the editor has handled it. */
  const checkAfterInput = (lines: readonly number[]) => options.checkAfterInput?.(view, lines);

  /** See `EditorView.pressing`. An edit or a selection set meanwhile ends it early. */
  let pressing = false;

  /**
   * Whether the last thing done in the editor was a press, not a key or a
   * composition. The selection can still change once the button is released
   * (a click in selected text).
   */
  let pressedLast = false;
  /**
   * Whether a composition's end still has to scroll to the caret: a key is
   * down, or all of it came at once (an emoji picker, dictation). Otherwise
   * the page has followed the composed text already, and what ends it may be
   * a press elsewhere, on some platforms before its mousedown.
   */
  let followsCompositionEnd = false;

  /**
   * `caret.follow`, for what a press may have caused as well as typing: if
   * not `typed`, only where the page follows presses.
   */
  const followIfTyped = (typed: boolean) => {
    if (typed || options.typingArea?.followsPress() === true) caret.follow();
  };

  const moveSelection = (selection: Selection) => {
    state = setSelection(state, selection);
    showSelection();
    checkAfterInput([]);
  };

  const select = (selection: Selection) => {
    pressing = false;
    moveSelection(selection);
  };

  /** Whether `showSource` has run yet (see `EditorView.showsSelectionSource`). */
  let selectionSourceShown = false;

  /** Redraws the source that shows depending on where the selection is. */
  const showSource = () => {
    selectionSourceShown = true;
    showLineMarks(element, state.note, state.selection);
    if (!pressing) showInlineSource(element, state.selection);
  };

  /** The browser moved the DOM selection; the model already has it. */
  const selectionMoved = () => {
    showSource();
    revealFocusInCodeBlock(element);
    caret.update();
    suggestions.update();
  };

  /**
   * The browser moved the selection, and the source it reaches is still
   * hidden: takes the ends of the selection that are at a line's start or
   * end on screen out over the hidden source there.
   */
  const settleSelection = () => {
    const { anchor, focus } = state.selection;
    const outside: Selection = {
      anchor: outsideHiddenSource(element, anchor),
      focus: outsideHiddenSource(element, focus),
    };
    if (
      comparePositions(anchor, outside.anchor) === 0 &&
      comparePositions(focus, outside.focus) === 0
    ) {
      selectionMoved();
      return;
    }
    state = setSelection(state, outside);
    showSelection();
  };

  /**
   * Shows the model's selection. Links and inline marks expand before the DOM
   * selection is written, so it is never put in hidden source.
   * With `typed`, it is where typing or deleting text left it, which is what
   * opens the link suggestions.
   */
  const showSelection = (typed = false) => {
    showSource();
    writeDomSelection(element, state.selection);
    revealFocusInCodeBlock(element);
    caret.update();
    if (typed) suggestions.typed();
    else suggestions.update();
  };

  // The undo steps of this editor, kept in memory for as long as it is mounted.
  let history: History = emptyHistory;

  const textListeners = new Set<() => void>();
  const textChanged = () => {
    for (const listener of textListeners) listener();
  };

  /**
   * Draws the lines `change` touched and the images they embed, shows the
   * selection with `show`, then runs the dev check on the lines drawn.
   * Every edit is drawn through here, so none goes unchecked.
   */
  const drawChange = (change: LineChange, show: () => void = () => showSelection()) => {
    pressing = false;
    const drawn = renderChange(element, state.note, change);
    images.sync();
    show();
    checkAfterInput(drawn);
  };

  const applyAndRender = (intent: EditIntent, range: Selection | undefined) => {
    const target = range === undefined ? syncedState() : setSelection(state, range);
    const edit = applyEditIntent(target, intent);
    history = recordEdit(history, target, edit, editKindOf(intent), performance.now());
    state = edit.state;
    const changed = changesText(target, edit);
    drawChange(edit.change, () => showSelection(changed && typesText(intent)));
    // A task's box is pressed wherever the caret is.
    if (intent._tag !== "ToggleTask") caret.follow();
    if (changed) textChanged();
  };

  /** Edits from outside waiting for a composition to end. */
  const waiting: ((text: string) => readonly Replacement[])[] = [];

  const replace = (replacementsFor: (text: string) => readonly Replacement[]) => {
    if (composition !== undefined) {
      waiting.push(replacementsFor);
      return;
    }
    const replacements = replacementsFor(serializeNoteText(state.note));
    if (replacements.length === 0) return;
    const before = syncedState();
    const edit = replaceRanges(before, replacements);
    history = recordEdit(history, before, edit, "alone", performance.now());
    state = edit.state;
    // Writing the DOM selection would take the focus from wherever it is.
    drawChange(edit.change, () => {
      if (element.contains(document.activeElement)) showSelection();
      else showSource();
    });
    textChanged();
  };

  /** Undo or redo: back to the state before or after a step, scrolled to its caret. */
  const moveInHistory = (move: HistoryMove) => {
    if (composition !== undefined) return;
    const moved = move === "undo" ? undo(history) : redo(history);
    if (moved === undefined) return;
    history = moved.history;
    state = moved.edit.state;
    drawChange(moved.edit.change, () => {
      showSelection();
      if (!caret.reveal()) {
        lineElementsOf(element)[state.selection.focus.line]?.scrollIntoView({ block: "nearest" });
      }
      caret.follow();
    });
    // Only steps that changed the text are kept, so moving through one always does.
    textChanged();
  };

  /** Who waits for the editor to handle its next selectionchange or composition end. */
  const handledWaiters: (() => void)[] = [];
  const handled = () => {
    for (const resolve of handledWaiters.splice(0)) resolve();
  };
  const nextHandled = () =>
    new Promise<"handled">((resolve) => handledWaiters.push(() => resolve("handled")));
  let destroyed = false;

  /**
   * Whether the DOM selection is somewhere the model does not have yet: the
   * browser moved it, and the selectionchange that tells the editor is still
   * to come. Outside the editor, the editor has nothing to handle.
   */
  const selectionPending = (): boolean => {
    const dom = readDomSelection(element);
    if (dom === undefined) return false;
    const { anchor, focus } = state.selection;
    return comparePositions(dom.anchor, anchor) !== 0 || comparePositions(dom.focus, focus) !== 0;
  };

  // Lines are redrawn while the editor handles an event, so once nothing is
  // left to handle, they are drawn.
  const settled = async (): Promise<void> => {
    // Handlers change these while the loops wait.
    const composing = () => composition !== undefined && !destroyed;
    const selectionToHandle = () => selectionPending() && !destroyed;
    while (composing()) await nextHandled();
    while (selectionToHandle()) {
      // The browser fires a selectionchange before the next frame's tasks are
      // done; if none came, none is coming, so this resolves after a frame
      // rather than waiting forever for one.
      const by = await Promise.race([nextHandled(), afterFrame()]);
      if (by === "frame") return;
    }
  };

  /** The state with the selection the DOM has now, which the browser may have moved. */
  const syncedState = (): EditorState => {
    const selection = readDomSelection(element);
    return selection === undefined ? state : setSelection(state, selection);
  };

  /**
   * Where a caret move ends when the editor makes it itself: into or inside
   * the hanging text a line starts with (a heading's, list item's or quote's
   * marks), where every column is one stop; Home on the first visual row of a
   * line with an opening mark; and one character left or right to the
   * edge of source that is still hidden, where the browser would skip or stop
   * short of it. Undefined leaves the move to the browser.
   */
  const motionTarget = (motion: Motion, selection: Selection): Position | undefined => {
    const { focus } = selection;
    if (motion === "lineStart") {
      const markEnd = openingMarkEnd(state.note, focus.line);
      if (markEnd === undefined) return undefined;
      if (focus.column > markEnd && !onSameRow(element, focus, { ...focus, column: markEnd })) {
        return undefined;
      }
      const column = openingMarkLineStart(state.note, focus);
      return column === undefined ? undefined : { ...focus, column };
    }
    const backward = motion === "left";
    const inHanging = stepInHangingText(state.note, focus, backward ? "backward" : "forward");
    if (inHanging !== undefined) return inHanging;
    const next = backward ? positionBefore(state.note, focus) : positionAfter(state.note, focus);
    return touchesHiddenSource(element, next) ? next : undefined;
  };

  /** Whether ↑ from `selection` leaves the editor: a caret on the note's first visual row. */
  const leavesUp = (selection: Selection): boolean =>
    isCollapsed(selection) &&
    selection.focus.line === 0 &&
    onSameRow(element, selection.focus, caretAt(0, 0).focus);

  const onMotion = (motion: Motion, extend: boolean): boolean => {
    const { selection } = syncedState();
    if (motion === "up") {
      if (extend || options.onUpFromTop === undefined || !leavesUp(selection)) return false;
      return options.onUpFromTop();
    }
    // Without Shift, the browser collapses a selection to one of its ends.
    if (motion !== "lineStart" && !extend && !isCollapsed(selection)) return false;
    const target = motionTarget(motion, selection);
    if (target === undefined) return false;
    select(
      extend ? { anchor: selection.anchor, focus: target } : caretAt(target.line, target.column),
    );
    caret.follow();
    return true;
  };

  // Attached before the input layer, so while the list is open its keys reach it first.
  const suggestions =
    options.linkFiles === undefined
      ? { typed: () => {}, update: () => {}, destroy: () => {} }
      : attachLinkSuggestions(element, container, {
          files: options.linkFiles,
          state: () => state,
          composing: () => composition !== undefined,
          bottom: () => options.typingArea?.now()?.bottom,
          complete: (linkText) =>
            applyAndRender({ _tag: "CompleteLink", text: linkText }, undefined),
        });

  const detachInput = attachInput(element, {
    onEditIntent: applyAndRender,
    selectedText: () => selectedText(syncedState()),
    onSelectAll: () => select(selectAll(state).selection),
    indentsItems: () => indentsItems(syncedState()),
    onMotion,
    onDragPastHanging: (position) => {
      const { anchor, focus } = syncedState().selection;
      if (focus.line === position.line && focus.column === position.column) return;
      moveSelection({ anchor, focus: position });
    },
    onPressStart: () => {
      pressing = true;
    },
    onPressEnd: () => {
      if (!pressing) return;
      pressing = false;
      // A press that was taken over (Cmd+click on a link) may leave the
      // selection outside the editor: then there is nothing to show.
      if (composition !== undefined || readDomSelection(element) === undefined) return;
      state = syncedState();
      settleSelection();
      followIfTyped(false);
      checkAfterInput([]);
    },
    onMarkerPress: (position, extend) => {
      // A task's box only checks or unchecks it: the caret and the focus stay where they are.
      if (taskBoxOf(state.note, position.line) !== undefined) {
        applyAndRender({ _tag: "ToggleTask", line: position.line }, state.selection);
        return;
      }
      const { anchor } = syncedState().selection;
      element.focus({ preventScroll: true });
      select(extend ? { anchor, focus: position } : caretAt(position.line, position.column));
    },
    onHistory: moveInHistory,
    onSelectionChange: (vertical) => {
      if (composition === undefined) {
        // Not when the caret is where it was: the editor's own writing of the
        // selection, or the focus coming back to someone reading elsewhere.
        const moved = selectionPending();
        state = syncedState();
        // Setting the selection would lose the column ↑ and ↓ come back to.
        if (vertical || pressing) selectionMoved();
        else settleSelection();
        if (moved && !pressing) followIfTyped(!pressedLast);
        checkAfterInput([]);
      } else {
        caret.update();
        followIfTyped(!pressedLast);
        followsCompositionEnd = false;
      }
      handled();
    },
    onCompositionStart: () => {
      pressing = false;
      pressedLast = false;
      followsCompositionEnd = true;
      state = syncedState();
      selectionMoved();
      composition = startComposition(state);
    },
    onCompositionEnd: () => {
      if (composition === undefined) return;
      const ended = endComposition(element, state, composition);
      composition = undefined;
      // Composed text is typing, one step with the typing around it.
      history = recordEdit(history, state, ended.edit, "typing", performance.now());
      const before = state;
      state = ended.edit.state;
      // A cancelled composition typed nothing.
      const changed = changesText(before, ended.edit);
      drawChange(ended.redraw, () => showSelection(changed));
      followIfTyped(followsCompositionEnd);
      if (changed) textChanged();
      for (const replacementsFor of waiting.splice(0)) replace(replacementsFor);
      handled();
    },
  });
  const detachLinkOpening = attachLinkOpening(element, options.onOpenLink);
  const detachLinkTapping =
    options.onOpenLink === undefined ? () => {} : attachLinkTapping(element, options.onOpenLink);
  const detachLinkPreview = attachLinkPreview(element, container, (urlEnd) => {
    element.focus();
    select({ anchor: urlEnd, focus: urlEnd });
  });
  const onFocusChange = () => caret.update();
  /**
   * Whether a mouse button, any of them, is going down on the editor: the
   * focus this brings comes before the browser is done with the mousedown.
   */
  let mouseGoingDown = false;
  // Focus that comes back without a press of the mouse (Tab, a dialog giving it
  // back) finds the selection where it was; a press places it where pressed.
  // `:active` alone does not tell them apart: Firefox sets it after the focus.
  const onFocus = () => {
    if (mouseGoingDown || element.matches(":active")) caret.update();
    else showSelection();
  };
  element.addEventListener("focus", onFocus);
  element.addEventListener("blur", onFocusChange);
  const onPress = () => {
    pressedLast = true;
  };
  const onKey = () => {
    pressedLast = false;
    followsCompositionEnd = true;
  };
  const onKeyUp = () => {
    followsCompositionEnd = false;
  };
  // Before the input layer hears of the same press or key.
  element.addEventListener("mousedown", onPress, { capture: true });
  element.addEventListener("keydown", onKey, { capture: true });
  element.addEventListener("keyup", onKeyUp);
  // The key can be released elsewhere.
  element.addEventListener("blur", onKeyUp);
  // A code block scrolling sideways moves the text under the caret.
  element.addEventListener("scroll", onFocusChange, { capture: true });

  /** The copy button `target` is, if it is one. */
  const copyButtonOf = (target: EventTarget | null): Element | null =>
    target instanceof Element ? target.closest(`.${CODE_COPY_CLASS}`) : null;
  // Pressing the copy button must not move the caret or take the focus.
  // Pressing an image area puts the caret at the end of the line above it.
  const onMouseDown = (event: MouseEvent) => {
    mouseGoingDown = true;
    setTimeout(() => {
      mouseGoingDown = false;
    }, 0);
    if (copyButtonOf(event.target) !== null) event.preventDefault();
    const figures =
      event.target instanceof Element ? event.target.closest(`.${FIGURES_CLASS}`) : null;
    if (figures === null || event.button !== 0) return;
    event.preventDefault();
    const line = lineElementsOf(element).findIndex(
      (candidate) => candidate === figures.previousElementSibling,
    );
    if (line === -1) return;
    element.focus({ preventScroll: true });
    select(caretAt(line, lineText(state.note, line).length));
  };
  const onClick = (event: MouseEvent) => {
    const button = copyButtonOf(event.target);
    const opening = button?.parentElement?.querySelector(`.${LINE_CLASS}`);
    if (opening == null) return;
    const line = lineElementsOf(element).findIndex((candidate) => candidate === opening);
    const content = codeBlockContent(state.note, line);
    void fromPromise(
      () => navigator.clipboard.writeText(content),
      (cause) => new ClipboardWriteFailed(cause),
    ).then((result) =>
      match(result, {
        Ok: () => {},
        // No message for a failed write: the note is unchanged, nothing is
        // left to undo, and pressing the button again retries.
        Err: ({ error }) => match(error, { ClipboardWriteFailed: () => {} }),
      }),
    );
  };
  element.addEventListener("mousedown", onMouseDown);
  element.addEventListener("click", onClick);

  const view: EditorView = {
    element,
    state: () => state,
    text: () => serializeNoteText(state.note),
    select,
    replace,
    onTextChange: (listener) => {
      textListeners.add(listener);
      return () => textListeners.delete(listener);
    },
    focus: () => {
      element.focus();
      select(state.selection);
    },
    composing: () => composition !== undefined,
    showsSelectionSource: () => selectionSourceShown,
    pressing: () => pressing,
    settled,
    destroy: () => {
      destroyed = true;
      handled();
      detachInput();
      suggestions.destroy();
      images.destroy();
      detachLinkOpening();
      detachLinkTapping();
      detachLinkPreview();
      element.removeEventListener("focus", onFocus);
      element.removeEventListener("blur", onFocusChange);
      element.removeEventListener("mousedown", onPress, { capture: true });
      element.removeEventListener("keydown", onKey, { capture: true });
      element.removeEventListener("keyup", onKeyUp);
      element.removeEventListener("blur", onKeyUp);
      element.removeEventListener("scroll", onFocusChange, { capture: true });
      element.removeEventListener("mousedown", onMouseDown);
      element.removeEventListener("click", onClick);
      caret.destroy();
      textListeners.clear();
      container.remove();
    },
  };
  return view;
};
