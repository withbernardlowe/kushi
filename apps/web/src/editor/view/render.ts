import { panic, unreachable } from "@kushi/core/lib/result/index.ts";
import {
  type BlockLine,
  describeLine,
  type Embed,
  embedsOf,
  isListLine,
  linesShowingSource,
  type NoteText,
  type InlineStyle,
  type LineChange,
  noteContextOf,
  orderedRange,
  sameBlockLine,
  type Selection,
  selectionTouches,
  type Span,
  type TextRange,
} from "@kushi/core/editor/core/index.ts";
import { HANGING_ATTRIBUTE, LINE_CLASS, lineElementsOf } from "./dom-position.ts";

export { LINE_CLASS } from "./dom-position.ts";

/**
 * Draws a whole code block, so its lines share one background and scroll
 * sideways together. Holds the scroller with the line elements, and the
 * copy button.
 */
const CODE_BLOCK_CLASS = "kushi-code-block";

/** Inside a code block: scrolls its line elements, and holds nothing else. */
const CODE_SCROLL_CLASS = "kushi-code-scroll";

/** A code block's copy button, which the editor listens for. */
export const CODE_COPY_CLASS = "kushi-code-copy";

/** Holds a heading's raw `#`s, drawn hanging left of the margin (see editor.css). */
export const HEADING_MARK_CLASS = "kushi-heading-mark";

/**
 * Holds a task's raw marker and box (`- [ ]`) with the indent before them.
 * Drawn as a box hanging where a list marker would (see editor.css); it is
 * also what a press on the box lands on.
 */
export const TASK_MARK_CLASS = "kushi-task-mark";

/**
 * Holds an unordered list item's raw marker (`-`, `*`, `+`) with the indent
 * before it. Drawn as a bullet hanging where the marker would (see
 * editor.css).
 */
export const BULLET_MARK_CLASS = "kushi-bullet-mark";

/**
 * Set on the line element of a heading, a task or an unordered list item
 * while the caret is at its start or the selection covers its opening mark:
 * the raw `#`s, `- [ ]` or `-` show instead of the level marker, the box or
 * the bullet.
 */
export const SOURCE_ATTRIBUTE = "data-show-source";

/**
 * Set on the line element the selection's focus is on. A heading shows its
 * level marker only there, and only while the editor has focus (see
 * editor.css).
 */
export const CARET_LINE_ATTRIBUTE = "data-caret-line";

/**
 * Set on a task's line element to the task's state: `open`, `done` or
 * `cancelled`. A done task's text steps back to ink-meta and a cancelled
 * one's to ink-faint, both struck through; a cancelled task's box holds a
 * dash.
 */
export const TASK_STATE_ATTRIBUTE = "data-task-state";

/**
 * Holds a list marker and the indent before it, drawn faint and hanging
 * outside the text, `marker-gap` left of it (see editor.css).
 */
export const LINE_MARK_CLASS = "kushi-line-mark";

/** Holds the whitespace right before a line's text, hanging just left of it, unseen. */
export const HANGING_SPACE_CLASS = "kushi-hanging-space";

/** Holds source always drawn faint, such as a divider's `---` or a table's `|`. */
export const MARK_CLASS = "kushi-mark";

/**
 * Holds an inline delimiter (`**`, `*`, `==`, `~~`, `` ` ``), shown only
 * while it is expanded. Its `data-from` and `data-to` are the styled range
 * it delimits in the line, both delimiters included.
 */
export const INLINE_MARK_CLASS = "kushi-inline-mark";

/**
 * Styles drawn on one element around all of a styled range, delimiters
 * included, so it gets one background: a code span or a highlight.
 */
type BoxStyle = Extract<InlineStyle, "code" | "highlight">;

export const BOX_CLASSES: Readonly<Record<BoxStyle, string>> = {
  code: "kushi-code",
  highlight: "kushi-highlight",
};

const isBoxStyle = (style: InlineStyle): style is BoxStyle => style in BOX_CLASSES;

/**
 * Holds a whole link. Its `data-from` and `data-to` are the link's range in
 * the line. An external link also has `data-url`, where it points, and
 * `data-url-end`, where its URL ends in the line; an internal link has
 * `data-target`, the file it names as written, without a heading.
 */
export const LINK_CLASS = "kushi-link";

/** Holds what a link shows while collapsed: its text, underlined. */
const LINK_TEXT_CLASS = "kushi-link-text";

/** Holds a link's source (`[`, `](url)`, `[[`, `]]`), shown only while it is expanded. */
export const LINK_MARK_CLASS = "kushi-link-mark";

/**
 * Holds the `#` between an internal link's note and heading, which shows
 * as ` › ` while the link is collapsed (see editor.css). The `#` is in a
 * link-mark element inside it, so it hides with the link's other source.
 */
export const LINK_SEPARATOR_CLASS = "kushi-link-separator";

/**
 * The image area: drawn right after a line element that holds embeds, not
 * editable and not part of any line's text, so positions, the selection and
 * the caret's moves pass over it. Holds one figure per embed, in order.
 */
export const FIGURES_CLASS = "kushi-figures";

/** Where one embed's image (or the box saying why there is none) is drawn. */
export const FIGURE_CLASS = "kushi-figure";

/** Set on each figure to the target of the embed it is drawn for, as written. */
export const FIGURE_TARGET_ATTRIBUTE = "data-target";

/**
 * Set on the line element of a line that holds embeds and whitespace only:
 * its source is hidden, keeping its place, unless the line shows its source.
 */
export const EMBED_ONLY_ATTRIBUTE = "data-embed-only";

/** The image area drawn after each line element that has one. */
const figuresOf = new WeakMap<Element, HTMLElement>();

/** The embed each figure is drawn for. */
const embedsOfFigures = new WeakMap<Element, Embed>();

/** The embed `figure` (a `FIGURE_CLASS` element) is drawn for. */
export const embedOfFigure = (figure: Element): Embed =>
  embedsOfFigures.get(figure) ?? panic("a figure was drawn for no embed");

/** The image area for `embeds`: an empty figure for each, filled in by `attachEmbedImages`. */
const renderFigures = (embeds: readonly Embed[]): HTMLElement => {
  const area = document.createElement("div");
  area.className = FIGURES_CLASS;
  area.contentEditable = "false";
  for (const embed of embeds) {
    const figure = document.createElement("span");
    figure.className = FIGURE_CLASS;
    figure.setAttribute(FIGURE_TARGET_ATTRIBUTE, embed.target);
    embedsOfFigures.set(figure, embed);
    area.append(figure);
  }
  return area;
};

/** Set on a link or an inline mark while the selection touches its range: its source shows. */
export const EXPANDED_ATTRIBUTE = "data-expanded";

export const STYLE_CLASSES: Readonly<Record<Exclude<InlineStyle, BoxStyle | "link">, string>> = {
  strong: "kushi-strong",
  em: "kushi-em",
  strike: "kushi-strike",
};

const styleClasses = (span: Span): string[] =>
  span.styles.flatMap((style) =>
    isBoxStyle(style) || style === "link" ? [] : [STYLE_CLASSES[style]],
  );

/** `raw` in a span element with `classes`, or a bare text node when there are none. */
const wrap = (raw: string, classes: readonly string[]): Node => {
  if (classes.length === 0) return document.createTextNode(raw);
  const element = document.createElement("span");
  element.className = classes.join(" ");
  element.append(raw);
  return element;
};

/** Records on `element` the range of the line that expands it (see `showInlineSource`). */
const setRange = (element: HTMLElement, range: TextRange): void => {
  element.dataset["from"] = String(range.from);
  element.dataset["to"] = String(range.to);
};

/** `raw` in an element of `className` that is drawn outside the line's text flow. */
const hanging = (raw: string, className: string): HTMLElement => {
  const element = document.createElement("span");
  element.className = className;
  element.setAttribute(HANGING_ATTRIBUTE, "");
  element.append(raw);
  return element;
};

/**
 * Makes a hanging element of a quote's `>` hang at its own level's text
 * edge (`--hang-level`, see editor.css) rather than the line's.
 */
const hangingAt = (element: HTMLElement, span: Span): HTMLElement => {
  if (span.hangLevel !== undefined) {
    element.dataset["hangLevel"] = String(span.hangLevel);
    element.style.setProperty("--hang-level", String(span.hangLevel));
  }
  return element;
};

/**
 * Draws one span of a line. Inside a code span, the strong, em and strike
 * styles are on the code element around it, so they are left off here.
 */
const renderSpan = (text: string, span: Span, inCode: boolean): Node => {
  const raw = text.slice(span.from, span.to);
  const classes = inCode ? [] : styleClasses(span);
  switch (span.role) {
    case "text":
      return wrap(raw, classes);
    case "mark":
      return wrap(raw, [...classes, MARK_CLASS]);
    case "inline-mark": {
      const element = document.createElement("span");
      element.className = [...classes, INLINE_MARK_CLASS].join(" ");
      setRange(element, span.styled ?? panic("an inline mark delimits no styled range"));
      element.append(raw);
      return element;
    }
    case "link-mark":
      return wrap(raw, [...classes, LINK_MARK_CLASS]);
    case "link-separator": {
      const element = document.createElement("span");
      element.className = [...classes, LINK_SEPARATOR_CLASS].join(" ");
      element.append(wrap(raw, [LINK_MARK_CLASS]));
      return element;
    }
    case "heading-mark":
      return hanging(raw, HEADING_MARK_CLASS);
    case "line-mark":
      return hangingAt(hanging(raw, LINE_MARK_CLASS), span);
    case "bullet-mark":
      return hanging(raw, BULLET_MARK_CLASS);
    case "task-mark":
      return hanging(raw, TASK_MARK_CLASS);
    case "hanging-space":
      return hangingAt(hanging(raw, HANGING_SPACE_CLASS), span);
    default:
      return unreachable(span.role);
  }
};

/**
 * Draws a line's spans. Each link's spans go into one link element, its
 * text in a link-text element between its marks, so the link can collapse
 * and expand as a whole. A code span or highlight around a whole link is
 * drawn in pieces on either side of it and inside it.
 */
const renderSpans = (text: string, spans: readonly Span[]): Node[] => {
  const nodes: Node[] = [];
  for (let index = 0; index < spans.length;) {
    const link = spans[index]?.link;
    let end = index + 1;
    while (end < spans.length && spans[end]?.link?.from === link?.from) end += 1;
    const group = spans.slice(index, end);
    index = end;
    if (link === undefined) {
      nodes.push(...renderBoxes(text, group));
      continue;
    }
    const element = document.createElement("span");
    element.className = LINK_CLASS;
    setRange(element, link);
    if (link.kind === "external") {
      element.dataset["url"] = link.url;
      element.dataset["urlEnd"] = String(link.urlEnd);
    } else {
      element.dataset["target"] = text.slice(link.file.from, link.file.to);
    }
    const inText = (span: Span) => span.role !== "link-mark";
    const before = group.findIndex(inText);
    const after = group.findLastIndex(inText) + 1;
    const linkText = document.createElement("span");
    linkText.className = LINK_TEXT_CLASS;
    linkText.append(...renderBoxes(text, group.slice(before, after)));
    element.append(
      ...renderBoxes(text, group.slice(0, before)),
      linkText,
      ...renderBoxes(text, group.slice(after)),
    );
    nodes.push(element);
  }
  return nodes;
};

/**
 * Draws spans outside links, or within one part of a link. Consecutive
 * spans inside the same code span or highlight (delimiters and content) go
 * into one element for it, nested in the order the styles are, outermost
 * first. Two code spans or two highlights are never adjacent, since one
 * delimiter run cannot both close one and open the next. A code element
 * carries the styles around it, as its content is drawn without them.
 */
const renderBoxes = (
  text: string,
  spans: readonly Span[],
  boxed: ReadonlySet<BoxStyle> = new Set(),
): Node[] => {
  const nodes: Node[] = [];
  for (let index = 0; index < spans.length;) {
    const span = spans[index] ?? panic(`no span ${index}`);
    const box = span.styles.filter(isBoxStyle).find((style) => !boxed.has(style));
    if (box === undefined) {
      nodes.push(renderSpan(text, span, boxed.has("code")));
      index += 1;
      continue;
    }
    let end = index + 1;
    while (spans[end]?.styles.includes(box) === true) end += 1;
    const element = document.createElement("span");
    const carried = box === "code" ? styleClasses(span) : [];
    element.className = [BOX_CLASSES[box], ...carried].join(" ");
    element.append(...renderBoxes(text, spans.slice(index, end), new Set([...boxed, box])));
    nodes.push(element);
    index = end;
  }
  return nodes;
};

/**
 * Draws one line of raw text as an element. Its text content is exactly the
 * line's raw text; the images of its embeds go in an image area that
 * `placeLines` puts right after it. An empty line, or one ending in hanging text, ends in a
 * `<br>` so it has a row's height and the caret can sit on it.
 * `indentUnit` is the note's list indent, and `block` the block the line is
 * in, if any (see `NoteContext`).
 */
const renderLine = (
  text: string,
  indentUnit: number,
  block: BlockLine | undefined,
): HTMLElement => {
  const description = describeLine(text, indentUnit, block);
  const element = document.createElement("div");
  element.className = LINE_CLASS;
  element.dataset["kind"] = description.kind;
  if (description.kind === "heading") element.dataset["level"] = String(description.level);
  if ("part" in description) element.dataset["part"] = description.part;
  if (isListLine(description)) {
    element.style.setProperty("--list-level", String(description.level));
  }
  if (description.kind === "task") element.setAttribute(TASK_STATE_ATTRIBUTE, description.state);
  if (description.embedOnly === true) element.setAttribute(EMBED_ONLY_ATTRIBUTE, "");
  const embeds = embedsOf(description);
  if (embeds.length > 0) figuresOf.set(element, renderFigures(embeds));
  const quoteDepth =
    description.kind === "quote"
      ? description.depth
      : "quoteDepth" in description
        ? description.quoteDepth
        : undefined;
  if (quoteDepth !== undefined) {
    element.dataset["quoteDepth"] = String(quoteDepth);
    element.style.setProperty("--quote-depth", String(quoteDepth));
  }
  if (text !== "") element.append(...renderSpans(text, description.spans));
  // Hanging text is out of the line's flow, so a line that ends in it (such
  // as a bare `#`) needs a <br> too, or it has no height and the next line
  // is drawn over it.
  const last = element.lastChild;
  if (last === null || (last instanceof Element && last.hasAttribute(HANGING_ATTRIBUTE))) {
    element.append(document.createElement("br"));
  }
  return element;
};

/** Where `root` keeps the indent unit its lines were drawn with. */
const INDENT_UNIT_KEY = "indentUnit";

/** The place in a block each line element was drawn for, so a redraw can tell whether it moved. */
const drawnBlocks = new WeakMap<Element, BlockLine | undefined>();

/** Draws line `index` of `note`, remembering the block it was drawn in. */
const drawLine = (note: NoteText, index: number): HTMLElement => {
  const { indentUnit, blocks } = noteContextOf(note);
  const block = blocks[index];
  const element = renderLine(note.lines[index]?.text ?? "", indentUnit, block);
  drawnBlocks.set(element, block);
  return element;
};

/** Draws every line of the note into `root`. */
export const renderNote = (root: HTMLElement, note: NoteText): void => {
  const { indentUnit, blocks } = noteContextOf(note);
  root.dataset[INDENT_UNIT_KEY] = String(indentUnit);
  root.replaceChildren();
  placeLines(
    root,
    note.lines.map((_, index) => drawLine(note, index)),
    blocks,
  );
};

/**
 * Redraws the lines an edit touched, and the lines whose place in a block it
 * changed (typing a closing ``` redraws the lines it encloses). Every other
 * line element stays as it is. When the edit changed the note's indent unit,
 * every line's level may have changed, so the whole note is redrawn: the
 * price of letting notes indented by two and by four spaces both nest one
 * level per step (see `NoteContext`). Returns the lines it drew, by the
 * note's numbering.
 */
export const renderChange = (
  root: HTMLElement,
  note: NoteText,
  change: LineChange,
): readonly number[] => {
  const { from, removed, inserted } = change;
  if (removed === 0 && inserted === 0) return [];
  const { indentUnit, blocks } = noteContextOf(note);
  if (root.dataset[INDENT_UNIT_KEY] !== String(indentUnit)) {
    renderNote(root, note);
    return note.lines.map((_, index) => index);
  }
  const old = lineElementsOf(root);
  const shift = inserted - removed;
  if (old.length + shift !== note.lines.length) {
    panic(`the editor draws ${old.length} lines; an edit replaced ${from}+${removed}`);
  }
  const drawn: number[] = [];
  const lines = note.lines.map((_, index) => {
    const kept =
      index < from ? old[index] : index >= from + inserted ? old[index - shift] : undefined;
    if (kept !== undefined && sameBlockLine(drawnBlocks.get(kept), blocks[index])) return kept;
    drawn.push(index);
    return drawLine(note, index);
  });
  placeLines(root, lines, blocks);
  return drawn;
};

/**
 * Makes `root` draw `lines` in order: each code block's lines, from its
 * opening to its closing line, inside one block element, and every other
 * line directly in `root`. `blocks` says which block each line is in.
 * Elements already in place are not moved, so the browser lays out again
 * only what changed.
 */
const placeLines = (
  root: HTMLElement,
  lines: readonly HTMLElement[],
  blocks: readonly (BlockLine | undefined)[],
): void => {
  const items: HTMLElement[] = [];
  const reused = new Set<Element>();
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? panic(`no line ${index}`);
    const block = blocks[index];
    if (block?.block !== "code-block" || block.part !== "open") {
      items.push(line);
      const figures = figuresOf.get(line);
      if (figures !== undefined) items.push(figures);
      continue;
    }
    let close = index + 1;
    while (close < lines.length && blocks[close]?.part !== "close") close++;
    if (close === lines.length)
      panic(`the code block opening at line ${index} has no closing line`);
    const blockLines = lines.slice(index, close + 1);
    // Keep the block element one of these lines is already in, if any.
    const existing = blockLines
      .map((element) => element.closest<HTMLElement>(`.${CODE_BLOCK_CLASS}`))
      .find((element) => element !== null && !reused.has(element));
    const codeBlock = existing ?? createCodeBlock();
    reused.add(codeBlock);
    const scroller =
      codeBlock.querySelector<HTMLElement>(`.${CODE_SCROLL_CLASS}`) ??
      panic("a code block has no scroller");
    placeChildren(scroller, blockLines);
    items.push(codeBlock);
    index = close;
  }
  placeChildren(root, items);
};

/** An empty code block element: a scroller for its lines and the copy button. */
const createCodeBlock = (): HTMLElement => {
  const block = document.createElement("div");
  block.className = CODE_BLOCK_CLASS;
  const scroller = document.createElement("div");
  scroller.className = CODE_SCROLL_CLASS;
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = CODE_COPY_CLASS;
  copy.contentEditable = "false";
  copy.append("複製");
  block.append(scroller, copy);
  return block;
};

/**
 * Makes `parent`'s children exactly `children`, in order, moving only the
 * ones not already where they belong.
 */
const placeChildren = (parent: HTMLElement, children: readonly HTMLElement[]): void => {
  const wanted = new Set<Element>(children);
  for (const child of Array.from(parent.children)) if (!wanted.has(child)) child.remove();
  let cursor = parent.firstElementChild;
  for (const child of children) {
    if (child === cursor) {
      cursor = cursor.nextElementSibling;
    } else {
      parent.insertBefore(child, cursor);
    }
  }
};

/**
 * Sets `attribute` on exactly the line elements `marked`, under `root`,
 * touching no element whose state stays the same.
 */
const markLines = (root: HTMLElement, attribute: string, marked: ReadonlySet<Element>): void => {
  for (const element of root.querySelectorAll(`.${LINE_CLASS}[${attribute}]`)) {
    if (!marked.has(element)) element.removeAttribute(attribute);
  }
  for (const element of marked) {
    if (!element.hasAttribute(attribute)) element.setAttribute(attribute, "");
  }
};

/**
 * Draws the line marks that depend on where the selection is. The headings
 * and tasks the selection reaches into (see `linesShowingSource`) show their
 * raw `#`s or `- [ ]`, so the selected marks are drawn selected; every other
 * task shows its box. The line the selection's focus is on is marked, so a
 * heading there shows its level marker. All of them hang outside the text,
 * so nothing moves.
 */
export const showLineMarks = (root: HTMLElement, note: NoteText, selection: Selection): void => {
  const lineElements = lineElementsOf(root);
  const elementOf = (line: number): Element =>
    lineElements[line] ?? panic(`the editor has no line ${line}`);
  markLines(root, SOURCE_ATTRIBUTE, new Set(linesShowingSource(note, selection).map(elementOf)));
  markLines(root, CARET_LINE_ATTRIBUTE, new Set([elementOf(selection.focus.line)]));
};

/**
 * Scrolls the code block the selection's focus is in sideways, just enough
 * to show it. The browser does this for the caret it moves itself, but not
 * for a selection the editor sets after an edit.
 */
export const revealFocusInCodeBlock = (root: HTMLElement): void => {
  const selection = document.getSelection();
  const focus = selection?.focusNode;
  if (selection == null || focus == null || !root.contains(focus)) return;
  const scroller = (focus instanceof Element ? focus : focus.parentElement)?.closest(
    `.${CODE_SCROLL_CLASS}`,
  );
  if (scroller == null) return;
  const point = document.createRange();
  point.setStart(focus, selection.focusOffset);
  const rect = point.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  const padding = parseFloat(getComputedStyle(scroller).paddingInlineEnd) || 0;
  if (rect.right > view.right - padding) scroller.scrollLeft += rect.right - view.right + padding;
  else if (rect.left < view.left + padding) scroller.scrollLeft -= view.left + padding - rect.left;
};

/** Every element that expands while the selection touches its range. */
const EXPANDING = `.${LINK_CLASS}, .${INLINE_MARK_CLASS}`;

/**
 * Expands every link and every inline mark whose range the selection
 * touches (the caret anywhere from before its opening source to after its
 * closing source, or a selection over any part of it) and collapses the
 * rest. Nested ranges each go by their own. The only caret move that changes
 * the layout, on purpose.
 */
export const showInlineSource = (root: HTMLElement, selection: Selection): void => {
  const { start, end } = orderedRange(selection);
  const lineElements = lineElementsOf(root);
  const expand = new Set<Element>();
  for (let line = start.line; line <= end.line; line++) {
    for (const element of lineElements[line]?.querySelectorAll<HTMLElement>(EXPANDING) ?? []) {
      const range: TextRange = {
        from: Number(element.dataset["from"]),
        to: Number(element.dataset["to"]),
      };
      if (selectionTouches(selection, line, range)) expand.add(element);
    }
  }
  for (const shown of root.querySelectorAll(`[${EXPANDED_ATTRIBUTE}]`)) {
    if (!expand.has(shown)) shown.removeAttribute(EXPANDED_ATTRIBUTE);
  }
  for (const element of expand) {
    if (!element.hasAttribute(EXPANDED_ATTRIBUTE)) element.setAttribute(EXPANDED_ATTRIBUTE, "");
  }
};
