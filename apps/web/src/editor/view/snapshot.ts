/**
 * What the editor shows, read back from the screen, and whether that agrees
 * with the model. For tests and for agents checking the editor in dev:
 * nothing the editor needs to run imports this module, so a production build
 * leaves it out.
 *
 * The snapshot is read from the DOM, never worked out from the model, so a
 * broken screen shows up in it. It reads only the structure and attributes
 * the editor writes (line elements, the classes of span elements, data
 * attributes), never computed styles, so it reads the same in every browser.
 * Its shape follows the code: it is not a frozen interface.
 */
import {
  type BlockPart,
  describeNoteLine,
  embedsOf,
  type InlineStyle,
  isListLine,
  type LineDescription,
  linesShowingSource,
  orderedRange,
  type Selection,
  selectionTouches,
  type Span,
  type SpanRole,
  type TaskState,
} from "@kushi/core/editor/core/index.ts";
import { lineElementsOf, lineTextOf, readDomSelection } from "./dom-position.ts";
import type { EditorView } from "./editor.ts";
import {
  LINK_SUGGESTIONS_CLASS,
  SUGGESTION_FOLDER_CLASS,
  SUGGESTION_NAME_CLASS,
  SUGGESTION_STATUS_CLASS,
} from "./link-suggestions.ts";
import {
  BOX_CLASSES,
  BULLET_MARK_CLASS,
  EMBED_ONLY_ATTRIBUTE,
  EXPANDED_ATTRIBUTE,
  FIGURE_CLASS,
  FIGURE_TARGET_ATTRIBUTE,
  FIGURES_CLASS,
  HANGING_SPACE_CLASS,
  HEADING_MARK_CLASS,
  INLINE_MARK_CLASS,
  LINE_MARK_CLASS,
  LINK_CLASS,
  LINK_MARK_CLASS,
  LINK_SEPARATOR_CLASS,
  MARK_CLASS,
  SOURCE_ATTRIBUTE,
  STYLE_CLASSES,
  TASK_MARK_CLASS,
  TASK_STATE_ATTRIBUTE,
} from "./render.ts";

/**
 * What kind of line a line is drawn as, with what sets it apart from other
 * lines of its kind. Mirrors `LineDescription`, keeping only what the line
 * element records: `level` is a heading's level or a list line's level,
 * `quoteDepth` how many `>`s a quote or a quoted list line has.
 */
export type KnownLineKind = {
  readonly kind: LineDescription["kind"];
  readonly level?: number;
  readonly quoteDepth?: number;
  readonly part?: BlockPart;
  readonly taskState?: TaskState;
  readonly embedOnly?: true;
};

/**
 * A line kind as drawn, or, when the line element records a kind, number or
 * part no `LineDescription` has, what it records (`drawn`), which the model
 * never expects, so the check reports it.
 */
export type LineKind =
  | KnownLineKind
  | { readonly kind: "unrecognized"; readonly drawn: Readonly<Record<string, string>> };

/**
 * A range of a line's text as drawn: its role and the inline styles it is
 * inside, in a fixed order. Neighbouring ranges drawn alike are one span.
 */
export type SpanSnapshot = {
  readonly from: number;
  readonly to: number;
  readonly role: SpanRole;
  readonly styles: readonly InlineStyle[];
};

/** A link on a line: the range of the line's text it covers, and whether its source shows. */
export type LinkSnapshot = {
  readonly from: number;
  readonly to: number;
  readonly expanded: boolean;
};

/**
 * An inline mark (one `**` of a pair) on a line: the styled range it
 * delimits, both marks included, and whether it shows.
 */
export type InlineMarkSnapshot = {
  readonly from: number;
  readonly to: number;
  readonly expanded: boolean;
};

/** One line as drawn. */
export type LineSnapshot = {
  /** The raw text the line element holds. */
  readonly text: string;
  readonly kind: LineKind;
  /**
   * Whether the line shows its hidden source: a heading's `#`s, a task's
   * `- [ ]`, the source of a line of embeds only.
   */
  readonly showsSource: boolean;
  readonly spans: readonly SpanSnapshot[];
  /** The line's links, in order. */
  readonly links: readonly LinkSnapshot[];
  /** The line's inline marks, in order, so each closed pair is here twice. */
  readonly inlineMarks: readonly InlineMarkSnapshot[];
  /** The target of each embed whose image is drawn below the line, in order. */
  readonly embeds: readonly string[];
};

/** A file the link suggestions offer: its name as listed, and its folder when shown. */
export type CandidateSnapshot = {
  readonly name: string;
  /** Shown only when files of the same name are in other folders; `/` is the vault's root. */
  readonly folder?: string;
};

/**
 * The link suggestions: closed, or open with the candidates in order, the
 * chosen one's index, and the status shown instead of candidates
 * (listing the files, nothing matches).
 */
export type LinkSuggestionsSnapshot =
  | { readonly open: false }
  | {
      readonly open: true;
      readonly candidates: readonly CandidateSnapshot[];
      readonly chosen?: number;
      readonly status?: string;
    };

/** What the editor shows. */
export type EditorSnapshot = {
  readonly lines: readonly LineSnapshot[];
  /**
   * The DOM selection in the model's lines and columns; undefined when it
   * is not in the editor (the focus is elsewhere).
   */
  readonly selection: Selection | undefined;
  /** Whether an IME composition is in progress. */
  readonly composing: boolean;
  readonly linkSuggestions: LinkSuggestionsSnapshot;
};

/** Reads what `view` shows from its DOM. */
export const snapshotOf = (view: EditorView): EditorSnapshot => ({
  lines: lineElementsOf(view.element).map(lineSnapshotOf),
  selection: readDomSelection(view.element),
  composing: view.composing(),
  linkSuggestions: linkSuggestionsOf(view),
});

const linkSuggestionsOf = (view: EditorView): LinkSuggestionsSnapshot => {
  const list = view.element.parentElement?.querySelector(`.${LINK_SUGGESTIONS_CLASS}`);
  if (list == null || !list.matches(":popover-open")) return { open: false };
  const options = Array.from(list.querySelectorAll("[role=option]"));
  const candidates = options.map((option): CandidateSnapshot => {
    const name = option.querySelector(`.${SUGGESTION_NAME_CLASS}`)?.textContent ?? "";
    const folder = option.querySelector(`.${SUGGESTION_FOLDER_CLASS}`)?.textContent;
    return folder == null ? { name } : { name, folder };
  });
  const chosen = options.findIndex((option) => option.getAttribute("aria-selected") === "true");
  const status = list.querySelector(`.${SUGGESTION_STATUS_CLASS}`)?.textContent;
  return {
    open: true,
    candidates,
    ...(chosen === -1 ? {} : { chosen }),
    ...(status == null ? {} : { status }),
  };
};

/** The links or inline marks (by their class) in a line, each with its range and whether it shows. */
const expandingIn = (line: HTMLElement, className: string) =>
  Array.from(line.querySelectorAll<HTMLElement>(`.${className}`), (element) => ({
    from: Number(element.dataset["from"]),
    to: Number(element.dataset["to"]),
    expanded: element.hasAttribute(EXPANDED_ATTRIBUTE),
  }));

const lineSnapshotOf = (element: HTMLElement): LineSnapshot => ({
  text: lineTextOf(element),
  kind: kindOf(element),
  showsSource: element.hasAttribute(SOURCE_ATTRIBUTE),
  spans: spansOf(element),
  links: expandingIn(element, LINK_CLASS),
  inlineMarks: expandingIn(element, INLINE_MARK_CLASS),
  embeds: embedsBelow(element),
});

/** Every kind of line a `LineDescription` has, so one drawn can be told known. */
const LINE_KINDS: Readonly<Record<LineDescription["kind"], true>> = {
  blank: true,
  divider: true,
  body: true,
  heading: true,
  quote: true,
  "list-item": true,
  task: true,
  "list-continuation": true,
  "code-block": true,
  frontmatter: true,
};

const isLineKind = (value: string): value is LineDescription["kind"] =>
  Object.hasOwn(LINE_KINDS, value);

const PARTS: readonly BlockPart[] = ["open", "content", "close"];

const TASK_STATES: Readonly<Record<TaskState, true>> = { open: true, done: true, cancelled: true };

const isTaskState = (value: string): value is TaskState => Object.hasOwn(TASK_STATES, value);

/** A kind without the fields that are undefined, so two kinds compare equal by value. */
const lineKind = (fields: {
  kind: LineDescription["kind"];
  level: number | undefined;
  quoteDepth: number | undefined;
  part: BlockPart | undefined;
  taskState: TaskState | undefined;
  embedOnly: boolean;
}): KnownLineKind => ({
  kind: fields.kind,
  ...(fields.level === undefined ? {} : { level: fields.level }),
  ...(fields.quoteDepth === undefined ? {} : { quoteDepth: fields.quoteDepth }),
  ...(fields.part === undefined ? {} : { part: fields.part }),
  ...(fields.taskState === undefined ? {} : { taskState: fields.taskState }),
  ...(fields.embedOnly ? { embedOnly: true } : {}),
});

/** What a line element records of its kind, by name, leaving out what it does not record. */
const drawnKindOf = (element: HTMLElement): Record<string, string> => {
  const { kind, level, part, quoteDepth } = element.dataset;
  const taskState = element.getAttribute(TASK_STATE_ATTRIBUTE) ?? undefined;
  const listLevel = element.style.getPropertyValue("--list-level");
  const drawn: Record<string, string> = {};
  const fields = { kind, level, part, quoteDepth, taskState, listLevel };
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined && value !== "") drawn[name] = value;
  }
  return drawn;
};

const kindOf = (element: HTMLElement): LineKind => {
  const drawn = drawnKindOf(element);
  const { kind = "", level, part, quoteDepth, taskState, listLevel } = drawn;
  const numbers = [level, quoteDepth, listLevel];
  const recognized =
    isLineKind(kind) &&
    numbers.every((value) => value === undefined || /^\d+$/.test(value)) &&
    (part === undefined || PARTS.some((known) => known === part)) &&
    (taskState === undefined || isTaskState(taskState));
  if (!recognized) return { kind: "unrecognized", drawn };
  const numberIn = (value: string | undefined) => (value === undefined ? undefined : Number(value));
  return lineKind({
    kind,
    level: numberIn(level ?? listLevel),
    quoteDepth: numberIn(quoteDepth),
    part: PARTS.find((known) => known === part),
    taskState: taskState !== undefined && isTaskState(taskState) ? taskState : undefined,
    embedOnly: element.hasAttribute(EMBED_ONLY_ATTRIBUTE),
  });
};

/** The classes that give a span its role, nearest first wins. */
const ROLE_CLASSES: readonly (readonly [string, SpanRole])[] = [
  [LINK_SEPARATOR_CLASS, "link-separator"],
  [LINK_MARK_CLASS, "link-mark"],
  [INLINE_MARK_CLASS, "inline-mark"],
  [MARK_CLASS, "mark"],
  [HEADING_MARK_CLASS, "heading-mark"],
  [LINE_MARK_CLASS, "line-mark"],
  [BULLET_MARK_CLASS, "bullet-mark"],
  [TASK_MARK_CLASS, "task-mark"],
  [HANGING_SPACE_CLASS, "hanging-space"],
];

/** Every inline style, in the order a snapshot lists them, with the class that draws it. */
const STYLE_ORDER: readonly (readonly [InlineStyle, string])[] = [
  ["link", LINK_CLASS],
  ["code", BOX_CLASSES.code],
  ["highlight", BOX_CLASSES.highlight],
  ["strong", STYLE_CLASSES.strong],
  ["em", STYLE_CLASSES.em],
  ["strike", STYLE_CLASSES.strike],
];

/**
 * The role of a text node: from the nearest element around it that gives
 * one, except that a link mark inside a link separator is the separator.
 */
const roleOf = (ancestors: readonly Element[]): SpanRole => {
  for (const element of ancestors) {
    const found = ROLE_CLASSES.find(([className]) => element.classList.contains(className));
    if (found === undefined) continue;
    const [, role] = found;
    if (role !== "link-mark") return role;
    const separator = ancestors.some((around) => around.classList.contains(LINK_SEPARATOR_CLASS));
    return separator ? "link-separator" : role;
  }
  return "text";
};

const stylesOf = (ancestors: readonly Element[]): InlineStyle[] =>
  STYLE_ORDER.filter(([, className]) =>
    ancestors.some((element) => element.classList.contains(className)),
  ).map(([style]) => style);

/** The elements between `node` and the line element, nearest first. */
const ancestorsOf = (node: Node, line: Element): Element[] => {
  const ancestors: Element[] = [];
  for (let element = node.parentElement; element !== null && element !== line;) {
    ancestors.push(element);
    element = element.parentElement;
  }
  return ancestors;
};

const sameStyles = (a: readonly InlineStyle[], b: readonly InlineStyle[]): boolean =>
  a.length === b.length && a.every((style, index) => style === b[index]);

/** `spans` with each run of neighbours drawn alike joined into one. */
const joined = (spans: readonly SpanSnapshot[]): SpanSnapshot[] => {
  const result: SpanSnapshot[] = [];
  for (const span of spans) {
    const last = result.at(-1);
    if (
      last !== undefined &&
      last.to === span.from &&
      last.role === span.role &&
      sameStyles(last.styles, span.styles)
    ) {
      result[result.length - 1] = { ...last, to: span.to };
    } else {
      result.push(span);
    }
  }
  return result;
};

const spansOf = (line: HTMLElement): SpanSnapshot[] => {
  const spans: SpanSnapshot[] = [];
  let at = 0;
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (length === 0) continue;
    const ancestors = ancestorsOf(node, line);
    spans.push({ from: at, to: at + length, role: roleOf(ancestors), styles: stylesOf(ancestors) });
    at += length;
  }
  return joined(spans);
};

/** The targets of the figures in the image area drawn right after `line`, if any. */
const embedsBelow = (line: HTMLElement): string[] => {
  const area = line.nextElementSibling;
  if (area === null || !area.classList.contains(FIGURES_CLASS)) return [];
  return Array.from(area.querySelectorAll(`.${FIGURE_CLASS}`)).map(
    (figure) => figure.getAttribute(FIGURE_TARGET_ATTRIBUTE) ?? "",
  );
};

/** The spans `describeLine` gives, as a snapshot lists them. */
const expectedSpans = (spans: readonly Span[]): SpanSnapshot[] =>
  joined(
    spans.map((span) => ({
      from: span.from,
      to: span.to,
      role: span.role,
      styles: STYLE_ORDER.filter(([style]) => span.styles.includes(style)).map(([style]) => style),
    })),
  );

const expectedKind = (description: LineDescription): KnownLineKind =>
  lineKind({
    kind: description.kind,
    level:
      description.kind === "heading" || isListLine(description) ? description.level : undefined,
    quoteDepth:
      description.kind === "quote"
        ? description.depth
        : "quoteDepth" in description
          ? description.quoteDepth
          : undefined,
    part: "part" in description ? description.part : undefined,
    taskState: description.kind === "task" ? description.state : undefined,
    embedOnly: description.embedOnly === true,
  });

/**
 * The links among `spans`, each once, expanded as `showInlineSource` expands
 * them for `selection`; none expanded when the editor draws no selection yet.
 */
const expectedLinks = (
  spans: readonly Span[],
  selection: Selection | undefined,
  index: number,
): LinkSnapshot[] => {
  const links = new Map<number, LinkSnapshot>();
  for (const { link } of spans) {
    if (link === undefined || links.has(link.from)) continue;
    const expanded = selection !== undefined && selectionTouches(selection, index, link);
    links.set(link.from, { from: link.from, to: link.to, expanded });
  }
  return [...links.values()];
};

/** The inline marks among `spans`, expanded for `selection` as `expectedLinks` has it. */
const expectedInlineMarks = (
  spans: readonly Span[],
  selection: Selection | undefined,
  index: number,
): InlineMarkSnapshot[] =>
  spans.flatMap(({ styled }) => {
    if (styled === undefined) return [];
    const expanded = selection !== undefined && selectionTouches(selection, index, styled);
    return [{ from: styled.from, to: styled.to, expanded }];
  });

/**
 * What line `index` of the view's note should look like on screen, worked
 * out from the model; `showingSource` are the lines that show their source.
 */
const expectedLine = (
  view: EditorView,
  index: number,
  showingSource: ReadonlySet<number>,
): LineSnapshot => {
  const { note, selection } = view.state();
  const description = describeNoteLine(note, index);
  const shownFor = view.showsSelectionSource() ? selection : undefined;
  return {
    text: note.lines[index]?.text ?? "",
    kind: expectedKind(description),
    showsSource: showingSource.has(index),
    spans: expectedSpans(description.spans),
    links: expectedLinks(description.spans, shownFor, index),
    inlineMarks: expectedInlineMarks(description.spans, shownFor, index),
    embeds: embedsOf(description).map((embed) => embed.target),
  };
};

/** What a mismatch is about: the line count, the selection, or one item of a line. */
export type MismatchItem =
  | "line-count"
  | "selection"
  | "text"
  | "kind"
  | "showsSource"
  | "spans"
  | "links"
  | "inlineMarks"
  | "embeds";

/** The items of a line a check compares, in the order it reports them. */
const LINE_ITEMS = [
  "text",
  "kind",
  "showsSource",
  "spans",
  "links",
  "inlineMarks",
  "embeds",
] as const;

/** One way the screen disagrees with the model. */
export type Mismatch = {
  /**
   * The model's line it is on; for `line-count`, where the lines start to
   * differ; none for `selection`.
   */
  readonly line?: number;
  readonly item: MismatchItem;
  readonly expected: unknown;
  readonly actual: unknown;
};

/**
 * Which part of the note to check: all of it, or only some lines (by the
 * model's numbering). Only some lines always takes in, too, the lines the
 * selection is on and the lines that show their source or have a link or
 * an inline mark expanded, on screen or by the model, since moving the selection changes those.
 */
export type CheckScope = "whole" | { readonly lines: readonly number[] };

/** The items of a composing line the browser edits itself until the composition ends. */
const BROWSER_OWNED_ITEMS: ReadonlySet<MismatchItem> = new Set(["text", "spans", "inlineMarks"]);

/** The items that wait for the mouse button to be released (see `EditorView.pressing`). */
const PRESS_HELD_ITEMS: ReadonlySet<MismatchItem> = new Set(["links", "inlineMarks"]);

/**
 * The model's lines an IME composition in progress is on, if one is: the
 * browser edits their text in the DOM, joining them when it replaces a
 * selection across lines, and the model catches up only when it ends. The
 * model's selection stays where the composition started until then.
 */
const composingLines = (view: EditorView): ReadonlySet<number> | undefined => {
  if (!view.composing()) return undefined;
  const { start, end } = orderedRange(view.state().selection);
  const lines = new Set<number>();
  for (let line = start.line; line <= end.line; line++) lines.add(line);
  return lines;
};

const equal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * The lines whose look depends on where the selection is: the ones it is
 * on, and the ones that show their source or have a link or an inline mark
 * expanded, by the model (`showingSource`) or on screen.
 */
const linesTheSelectionShapes = (
  view: EditorView,
  showingSource: ReadonlySet<number>,
): number[] => {
  const { start, end } = orderedRange(view.state().selection);
  const lines = [...showingSource];
  for (let line = start.line; line <= end.line; line++) lines.push(line);
  lineElementsOf(view.element).forEach((element, index) => {
    if (element.matches(`[${SOURCE_ATTRIBUTE}], :has([${EXPANDED_ATTRIBUTE}])`)) lines.push(index);
  });
  return lines;
};

/**
 * How the screen of `view` disagrees with its model: none when they agree.
 * Compares the number of lines, unless a composition is in progress; the
 * DOM selection with the model's, unless a composition is in progress (the
 * browser then moves it itself) or it is
 * not in the editor (the model keeps it for when the focus comes back); and,
 * for each line in `scope`, its text, its kind, its spans and its embeds
 * with what `describeLine` says, and whether it shows its source and which
 * of its links and inline marks are expanded with what the model's selection makes them
 * (`linesShowingSource`, `selectionTouches`), or none of either before the
 * editor first shows its selection (`showsSelectionSource`). The text and
 * spans of the lines a composition is on, inline marks included, are the
 * browser's until it ends, so they are not compared meanwhile; nor is what
 * is expanded while the mouse button is held (`pressing`). A mismatch is an expected
 * outcome, not a defect, so it is returned, not raised.
 *
 * When a line is missing or extra on screen, the lines before and after it
 * are still matched up with the model's, so only the line count is reported
 * for it, at the line where the two start to differ.
 */
export const checkConsistency = (view: EditorView, scope: CheckScope = "whole"): Mismatch[] => {
  const { note, selection } = view.state();
  const elements = lineElementsOf(view.element);
  const expectedTexts = note.lines.map((line) => line.text);
  const actualTexts = elements.map(lineTextOf);
  const expectedCount = expectedTexts.length;
  const actualCount = actualTexts.length;
  const shortest = Math.min(expectedCount, actualCount);
  // How many lines on screen agree with the model's from the start, and then from the end.
  let head = 0;
  while (head < shortest && actualTexts[head] === expectedTexts[head]) head += 1;
  let tail = 0;
  while (
    tail < shortest - head &&
    actualTexts[actualCount - 1 - tail] === expectedTexts[expectedCount - 1 - tail]
  ) {
    tail += 1;
  }
  const showingSource = new Set(
    view.showsSelectionSource() ? linesShowingSource(note, selection) : [],
  );
  const browserOwns = composingLines(view);
  const mismatches: Mismatch[] = [];
  if (expectedCount !== actualCount && browserOwns === undefined) {
    mismatches.push({
      line: head,
      item: "line-count",
      expected: expectedCount,
      actual: actualCount,
    });
  }
  const domSelection = readDomSelection(view.element);
  if (!view.composing() && domSelection !== undefined && !equal(domSelection, selection)) {
    mismatches.push({ item: "selection", expected: selection, actual: domSelection });
  }
  /** The element drawing model line `index`, if it is matched up with one. */
  const elementFor = (index: number): HTMLElement | undefined => {
    if (index < head || expectedCount === actualCount) return elements[index];
    if (index >= expectedCount - tail) return elements[index - expectedCount + actualCount];
    return undefined;
  };
  const lines =
    scope === "whole"
      ? expectedTexts.map((_, index) => index)
      : [...new Set([...scope.lines, ...linesTheSelectionShapes(view, showingSource)])];
  for (const index of lines.toSorted((a, b) => a - b)) {
    const element = elementFor(index);
    if (element === undefined) continue;
    const expected = expectedLine(view, index, showingSource);
    const actual = lineSnapshotOf(element);
    for (const item of LINE_ITEMS) {
      if (browserOwns?.has(index) === true && BROWSER_OWNED_ITEMS.has(item)) continue;
      if (view.pressing() && PRESS_HELD_ITEMS.has(item)) continue;
      if (!equal(expected[item], actual[item])) {
        mismatches.push({ line: index, item, expected: expected[item], actual: actual[item] });
      }
    }
  }
  return mismatches;
};

/** How many mismatches a message lists before it only counts the rest. */
const LISTED = 5;

/**
 * A message listing `mismatches`: the first five, one per line, then how
 * many more there are.
 */
export const formatMismatches = (mismatches: readonly Mismatch[]): string => {
  const listed = mismatches.slice(0, LISTED).map((mismatch) => {
    const where = mismatch.line === undefined ? "" : `line ${mismatch.line}: `;
    return `- ${where}${mismatch.item}: expected ${JSON.stringify(mismatch.expected)}, actual ${JSON.stringify(mismatch.actual)}`;
  });
  const rest = mismatches.length - listed.length;
  return [
    `The editor's screen disagrees with its model in ${mismatches.length} place${mismatches.length === 1 ? "" : "s"}:`,
    ...listed,
    ...(rest > 0 ? [`… and ${rest} more (${mismatches.length} in all).`] : []),
  ].join("\n");
};

/**
 * Checks the lines an input drew, and the lines the selection shapes (see
 * `CheckScope`), and logs what disagrees with `console.error`, without
 * stopping the editor. The app passes it as the editor's `checkAfterInput`
 * in dev builds.
 */
export const logMismatches = (view: EditorView, lines: readonly number[]): void => {
  const mismatches = checkConsistency(view, { lines });
  // oxlint-disable-next-line no-console -- dev only: the console is where a developer driving the editor looks
  if (mismatches.length > 0) console.error(formatMismatches(mismatches));
};
