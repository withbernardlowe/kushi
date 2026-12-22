import { panic } from "@kushi/core/lib/result/index.ts";
import type { Position, Selection } from "@kushi/core/editor/core/index.ts";

/**
 * Elements marked with this attribute hold raw text drawn outside the line's
 * text flow (for example a heading's `#`s, hanging left of the margin). A
 * caret at their end is placed at the start of the text that follows, so an
 * IME composes there and not in the hanging text.
 */
export const HANGING_ATTRIBUTE = "data-kushi-hanging";

/** Every element that draws one line of the note has this class. */
export const LINE_CLASS = "kushi-line";

/**
 * The elements that draw each line, in order. Most are children of `root`,
 * but a code block's lines are inside the element that draws the block.
 */
export const lineElementsOf = (root: HTMLElement): HTMLElement[] =>
  Array.from(root.querySelectorAll<HTMLElement>(`.${LINE_CLASS}`));

const isHanging = (text: Text): boolean =>
  text.parentElement?.closest(`[${HANGING_ATTRIBUTE}]`) != null;

/**
 * The text nodes of a line element, in order. They hold exactly the line's
 * raw text: what the editor draws that is not raw text (such as a heading's
 * level marker) is generated content, not text nodes.
 */
const textNodesOf = (lineElement: Element): Text[] => {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(lineElement, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node instanceof Text) nodes.push(node);
  }
  return nodes;
};

/** The line element that `node` is in, if it is in one. */
const lineElementOf = (node: Node): HTMLElement | null =>
  (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(`.${LINE_CLASS}`) ??
  null;

/**
 * Converts a DOM position inside the editor into a model position. Returns
 * undefined for a position outside the editor.
 */
export const positionFromDom = (
  root: HTMLElement,
  node: Node,
  offset: number,
): Position | undefined => {
  if (node !== root && !root.contains(node)) return undefined;
  const lines = lineElementsOf(root);
  const point = document.createRange();
  point.setStart(node, offset);
  const lineElement = lineElementOf(node);
  if (lineElement === null) {
    // Between lines, as in the root or a code block: the start of the next
    // line, or the end of the last one.
    const line = lines.findIndex((element) => point.comparePoint(element, 0) >= 0);
    if (line !== -1) return { line, column: 0 };
    const last = lines.at(-1) ?? panic("the editor has no lines");
    return { line: lines.length - 1, column: lengthOf(last) };
  }
  const line = lines.indexOf(lineElement);
  let column = 0;
  for (const text of textNodesOf(lineElement)) {
    if (text === node) return { line, column: column + offset };
    // Count every text node that ends at or before the point.
    if (point.comparePoint(text, text.length) <= 0) column += text.length;
  }
  return { line, column };
};

const lengthOf = (lineElement: Element): number =>
  textNodesOf(lineElement).reduce((sum, text) => sum + text.length, 0);

/** The raw text a line element holds. */
export const lineTextOf = (lineElement: Element): string =>
  textNodesOf(lineElement)
    .map((text) => text.data)
    .join("");

/** The DOM point for a model position. Panics on a position the DOM does not have. */
export const domFromPosition = (
  root: HTMLElement,
  position: Position,
): { node: Node; offset: number } => {
  const lineElement =
    lineElementsOf(root)[position.line] ?? panic(`the editor has no line ${position.line}`);
  let remaining = position.column;
  const texts = textNodesOf(lineElement);
  // A line that ends in hanging text ends in a <br> (see render.ts): the
  // caret at its end goes before the <br>, in the line's flow.
  const br = lineElement.lastChild instanceof HTMLBRElement ? lineElement.lastChild : undefined;
  for (const [index, text] of texts.entries()) {
    // Right after hanging text, the caret belongs to what follows it.
    const followed = index < texts.length - 1 || br !== undefined;
    const skip = remaining === text.length && followed && isHanging(text);
    if (remaining <= text.length && !skip) {
      return { node: text, offset: remaining };
    }
    remaining -= text.length;
  }
  if (remaining === 0 && br !== undefined) {
    return { node: lineElement, offset: lineElement.childNodes.length - 1 };
  }
  if (texts.length === 0 && position.column === 0) return { node: lineElement, offset: 0 };
  return panic(`column ${position.column} is past the end of line ${position.line}`);
};

/** The editor's selection as the DOM has it, or undefined when it is outside the editor. */
export const readDomSelection = (root: HTMLElement): Selection | undefined => {
  const selection = document.getSelection();
  if (selection === null || selection.anchorNode === null || selection.focusNode === null) {
    return undefined;
  }
  const anchor = positionFromDom(root, selection.anchorNode, selection.anchorOffset);
  const focus = positionFromDom(root, selection.focusNode, selection.focusOffset);
  return anchor === undefined || focus === undefined ? undefined : { anchor, focus };
};

/** Makes the DOM selection match the model's. */
export const writeDomSelection = (root: HTMLElement, selection: Selection): void => {
  const anchor = domFromPosition(root, selection.anchor);
  const focus = domFromPosition(root, selection.focus);
  document.getSelection()?.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
};

/** One text node of a line: the columns it holds, and how it is drawn. */
type DrawnText = {
  readonly node: Text;
  readonly from: number;
  readonly to: number;
  /** False for the source of a collapsed link or inline style, which takes no room. */
  readonly shown: boolean;
  /** Drawn outside the line's text flow (see `HANGING_ATTRIBUTE`). */
  readonly hanging: boolean;
};

const drawnTextsOf = (lineElement: Element): DrawnText[] => {
  let at = 0;
  return textNodesOf(lineElement).map((node) => {
    const from = at;
    at += node.length;
    const shown = node.parentElement?.checkVisibility() === true;
    return { node, from, to: at, shown, hanging: isHanging(node) };
  });
};

const drawnTextsAt = (root: HTMLElement, line: number): DrawnText[] =>
  drawnTextsOf(lineElementsOf(root)[line] ?? panic(`the editor has no line ${line}`));

/**
 * Whether `position` is in collapsed source or right at its edge. There the
 * browser draws several columns at one place and picks one of them itself,
 * so a caret move that ends here has to be the editor's.
 */
export const touchesHiddenSource = (root: HTMLElement, { line, column }: Position): boolean =>
  drawnTextsAt(root, line).some((text) => !text.shown && text.from <= column && column <= text.to);

/**
 * `position`, moved out over collapsed source that is all there is between
 * it and the end of the line, or the start of the line's text. The browser
 * puts a caret at the end of a line that ends in bold before the hidden
 * `**`; what is typed at the end of a line belongs after them.
 */
export const outsideHiddenSource = (root: HTMLElement, position: Position): Position => {
  const { line, column } = position;
  const texts = drawnTextsAt(root, line);
  const after = texts.filter((text) => text.to > column);
  if (after.length > 0 && after.every((text) => !text.shown)) {
    return { line, column: after.at(-1)?.to ?? column };
  }
  const before = texts.filter((text) => text.from < column);
  const hidden = before.filter((text) => !text.shown);
  if (hidden.length > 0 && before.every((text) => !text.shown || text.hanging)) {
    return { line, column: hidden[0]?.from ?? column };
  }
  return position;
};

/**
 * The range from `start` to `end` without the collapsed source at its ends.
 * Next to it, a browser may start or end a word it deletes on the far side,
 * which would break up a pair of marks nobody sees.
 */
export const withoutHiddenEnds = (
  root: HTMLElement,
  start: Position,
  end: Position,
): { start: Position; end: Position } => {
  let from = start.column;
  for (const text of drawnTextsAt(root, start.line)) {
    if (!text.shown && text.from <= from && from < text.to) from = text.to;
  }
  let to = end.column;
  for (const text of drawnTextsAt(root, end.line).toReversed()) {
    if (!text.shown && text.from < to && to <= text.to) to = text.from;
  }
  // Nothing but hidden source: leave the range as the browser gave it.
  if (start.line === end.line && from >= to) return { start, end };
  return { start: { ...start, column: from }, end: { ...end, column: to } };
};

/**
 * The box of the character after `position`, or before it at the end of the
 * line, passing over collapsed source, which has no box. A collapsed range
 * at a soft wrap could be drawn at the end of one row or the start of the
 * next; a character is drawn on exactly one row.
 */
export const characterBox = (root: HTMLElement, position: Position): DOMRect => {
  const lineElement =
    lineElementsOf(root)[position.line] ?? panic(`the editor has no line ${position.line}`);
  const shown = drawnTextsOf(lineElement).filter((text) => text.shown && text.to > text.from);
  const text = shown.find(({ to }) => to > position.column) ?? shown.at(-1);
  if (text === undefined) return lineElement.getBoundingClientRect();
  const offset = Math.min(Math.max(position.column - text.from, 0), text.node.length - 1);
  const character = document.createRange();
  character.setStart(text.node, offset);
  character.setEnd(text.node, offset + 1);
  return character.getBoundingClientRect();
};

/**
 * Whether two positions in the same line are drawn on the same visual row.
 * A position at a soft wrap counts as the start of the row after it, where
 * the browser draws the caret after Home.
 */
export const onSameRow = (root: HTMLElement, a: Position, b: Position): boolean => {
  const first = characterBox(root, a);
  const second = characterBox(root, b);
  return Math.abs(first.top - second.top) < Math.max(first.height, second.height) / 2;
};
