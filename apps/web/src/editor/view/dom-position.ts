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

/**
 * The box of the character after `position`, or before it at the end of the
 * line. A collapsed range at a soft wrap could be drawn at the end of one row
 * or the start of the next; a character is drawn on exactly one row.
 */
export const characterBox = (root: HTMLElement, position: Position): DOMRect => {
  const lineElement =
    lineElementsOf(root)[position.line] ?? panic(`the editor has no line ${position.line}`);
  const from = Math.min(position.column, lineTextOf(lineElement).length - 1);
  if (from < 0) return lineElement.getBoundingClientRect();
  const start = domFromPosition(root, { line: position.line, column: from });
  const end = domFromPosition(root, { line: position.line, column: from + 1 });
  const character = document.createRange();
  character.setStart(start.node, start.offset);
  character.setEnd(end.node, end.offset);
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
