import { panic } from "../../lib/result/index.ts";
import type { BlockKind, BlockLine, BlockPart } from "./blocks.ts";
import {
  type Embed,
  type InlineStyle,
  type Link,
  parseInline,
  type StyledRange,
  type TextRange,
} from "./inline.ts";

export type { Embed, ImageSize, InlineStyle, Link, TextRange } from "./inline.ts";

/**
 * What a range of a line is, for drawing.
 *
 * - `text`: content.
 * - `heading-mark`: a heading's opening `#`s with the indent before and the
 *   spaces after them. Drawn as the hanging level marker, not inline.
 * - `inline-mark`: an inline delimiter (`**`, `*`, `==`, `~~`, `` ` ``) of a
 *   closed pair. Hidden, taking no room, until the selection touches the
 *   styled range it delimits (`Span.styled`), then drawn faint.
 * - `mark`: a heading's closing `#`s, a divider's `---`, a table row's `|`
 *   and a table's delimiter row, an embed's source, a code block's or
 *   frontmatter's opening and closing lines, or a frontmatter property's
 *   name. Always drawn, faint, so the layout does not change as the caret
 *   moves.
 * - `line-mark`: an ordered list item's marker (`1.`) with the indent before
 *   it, or a quote's `>`. Drawn faint, hanging outside the text, its right
 *   edge `marker-gap` left of where the text starts.
 * - `bullet-mark`: an unordered list item's marker (`-`, `*`, `+`) with the
 *   indent before it. Drawn as a bullet hanging where the marker would, or,
 *   while the caret is at the line's start, as its faint source.
 * - `task-mark`: a task's marker and box (`- [ ]`) with the indent before
 *   them. Drawn as a box hanging where a list marker would, or, while the
 *   caret is at the line's start, as its faint source growing leftwards.
 * - `hanging-space`: whitespace right before a line's text that is drawn
 *   outside it, so the text starts at its level's edge: the spaces after a
 *   list marker, or a continuation line's indent.
 * - `link-mark`: a link's source around its text (`[`, `](url "title")`,
 *   `[[`, `]]`). Hidden while the link is collapsed, drawn faint while it
 *   is expanded.
 * - `link-separator`: a `#` between an internal link's note and heading,
 *   in its text. Drawn as ` › ` while the link is collapsed (the text
 *   itself stays `#`), and as a faint `#` while it is expanded.
 */
export type SpanRole =
  | "text"
  | "heading-mark"
  | "inline-mark"
  | "mark"
  | "line-mark"
  | "bullet-mark"
  | "task-mark"
  | "hanging-space"
  | "link-mark"
  | "link-separator";

/**
 * A range of a line's text with its role and the inline styles it is inside,
 * outermost first. A pair's own marks carry its style: the `**` of
 * `**粗體**` are strong too. A span in a link carries it (and the `link`
 * style); every span of one link carries the same link.
 */
export type Span = TextRange & {
  readonly role: SpanRole;
  readonly styles: readonly InlineStyle[];
  readonly link?: Link;
  /**
   * For an `inline-mark`: the styled range it delimits, both delimiters
   * included. Each pair of nested styles has its own.
   */
  readonly styled?: TextRange;
  /** The embed this span is the whole source of: a faint `mark`, its image drawn below the line. */
  readonly embed?: Embed;
  /**
   * For a quote's `line-mark` (a `>`) and the `hanging-space` after it: the
   * level whose text edge it hangs outside, counting from 1 at the first
   * `>`. Absent on every other span, which hangs at the line's own text edge.
   */
  readonly hangLevel?: number;
};

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

/**
 * How to draw one line. Depends only on the line's own text, the block it is
 * in (see `scanBlocks`) and, for an indented list line, the note's list
 * indent unit; so an edit to one line changes how another is drawn only when
 * it opens or closes a block around it.
 *
 * - `blank`: empty or whitespace only; the break between two paragraphs.
 *   Drawn only `paragraph-gap` tall.
 * - `heading`: an ATX heading (`#` to `######`, then a space or the end of
 *   the line), as CommonMark has it. Its first span is the `heading-mark`;
 *   an optional closing sequence of `#`s at the end is a `mark`.
 * - `divider`: a thematic break, as CommonMark has it (three or more `-`,
 *   `*` or `_`, alone on the line). Its one span is a `mark`. `---` under a
 *   paragraph is a divider too: Setext headings are not supported (ADR 0005).
 * - `list-item`: a list item: indent, a marker (`-`, `*`, `+`, or one to
 *   nine digits and `.` or `)`), then a space or tab. Its first span is the
 *   `line-mark` (the `bullet-mark` when unordered), then the `hanging-space` after the marker. Its `level`
 *   (from 1) comes from the indent alone; see `listIndentUnit`.
 * - `task`: a list item whose text starts with a box, `[ ]`, `[x]` (or
 *   `[X]`) or `[-]`, then a space, a tab or the end of the line. Its first
 *   span is the `task-mark` (indent, marker, spaces and box), then the
 *   `hanging-space` after the box, if any. Its `state` is what the box
 *   holds: open (a space), done (an x) or cancelled (a -).
 * - `list-continuation`: text indented at least two columns without a marker,
 *   such as the second paragraph of a list item. Its indent is a
 *   `hanging-space` and its text lines up with the text of the item at
 *   `level`.
 * - `body`: ordinary text. Tables are body text too, not drawn as tables:
 *   only their `|` and delimiter row are faint marks. Markdown that is not
 *   rendered yet (an embed of anything but an image) is body text.
 *
 * - `quote`: up to three spaces of indent, then `>`s, each further one
 *   after at most one space or tab; `depth` is how many. Each `>` is a
 *   `line-mark` hanging at its own level (`hangLevel`), the space after it a
 *   `hanging-space`; the rest is quote text, even a `#` or `---`. A quote
 *   line whose rest is a list item or continues one is a `list-item` or
 *   `list-continuation` (or `task`) with a `quoteDepth`, its list level
 *   counted inside the quote.
 * - `code-block`: a line of a closed code block. Its opening and closing
 *   lines (the ``` and the language name) are one faint `mark`; its content
 *   is one `text` span, shown as written, with nothing parsed.
 * - `frontmatter`: a line of the closed frontmatter at the top of the note.
 *   Its `---` (or closing `...`) lines are one faint `mark`; a content line
 *   is shown as written, with only its property name, if any, a `mark`.
 *
 * Every kind but `blank`, `divider`, `code-block` and `frontmatter` carries inline styles:
 * code spans, `*em*`, `**strong**`, `==highlight==`, `~~strike~~`, links and
 * embeds. A line that holds embeds and whitespace only is `embedOnly`: its
 * source can hide while the caret is elsewhere, its images staying below it.
 */
export type LineDescription = LineShape & {
  readonly embedOnly?: true;
  /**
   * The `![[ ]]` of files other than images on the line, drawn as plain
   * text for now but links to files all the same (see `Inline`). Absent
   * when there are none.
   */
  readonly fileEmbeds?: readonly Embed[];
};

/** What a task's box holds: a space (open), an x (done) or a - (cancelled). */
export type TaskState = "open" | "done" | "cancelled";

type LineShape =
  | { readonly kind: "blank" | "divider" | "body"; readonly spans: readonly Span[] }
  | { readonly kind: "heading"; readonly level: HeadingLevel; readonly spans: readonly Span[] }
  | { readonly kind: "quote"; readonly depth: number; readonly spans: readonly Span[] }
  | {
      readonly kind: "list-item";
      readonly ordered: boolean;
      readonly level: number;
      /** How many `>`s the item is quoted in; absent outside a quote. */
      readonly quoteDepth?: number;
      /** The marker itself: `-`, `*`, `+`, or the number and its `.` or `)`. */
      readonly marker: TextRange;
      readonly spans: readonly Span[];
    }
  | {
      readonly kind: "task";
      readonly state: TaskState;
      readonly ordered: boolean;
      readonly level: number;
      /** How many `>`s the task is quoted in; absent outside a quote. */
      readonly quoteDepth?: number;
      /** The list marker before the box: `-`, `*`, `+`, or the number and its `.` or `)`. */
      readonly marker: TextRange;
      /** The box, `[ ]`, `[x]` or `[-]`; the one character inside it is its state. */
      readonly box: TextRange;
      readonly spans: readonly Span[];
    }
  | {
      readonly kind: "list-continuation";
      readonly level: number;
      /** How many `>`s the line is quoted in; absent outside a quote. */
      readonly quoteDepth?: number;
      readonly spans: readonly Span[];
    }
  | { readonly kind: BlockKind; readonly part: BlockPart; readonly spans: readonly Span[] };

/** How many columns one level of list indent is in a note; a tab is always one level. */
const DEFAULT_INDENT_UNIT = 2;

const BLANK = /^[ \t]*$/;

/** Up to three spaces of indent, then three or more of one of `-`, `*`, `_`, spaces and tabs between. */
const DIVIDER = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

/** Up to three spaces of indent, one to six `#`, then spaces or tabs or the end of the line. */
const HEADING_OPENING = /^ {0,3}#{1,6}(?:[ \t]+|$)/;

/**
 * A heading's optional closing sequence, matched against the text after its
 * opening: a run of `#` at the end of the line, before only spaces or tabs,
 * and either right after the opening (whose spaces separate it) or after a
 * space or tab.
 */
const HEADING_CLOSING = /(?:^|[ \t])(#+)[ \t]*$/;

/**
 * A table row, told from its own line alone: it starts with `|` after up to
 * three spaces of indent. Rows written without a leading `|` stay plain.
 */
const TABLE_ROW = /^ {0,3}\|/;

/** A table's delimiter row, such as `|---|:--:|`; it must hold at least one `|`. */
const TABLE_DELIMITER_ROW = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

const LEVELS = [1, 2, 3, 4, 5, 6] as const;

/** Indent, a list marker, then the spaces or tabs before the item's text (or the end of the line). */
const LIST_ITEM = /^([ \t]*)(?:([-*+])|(\d{1,9}[.)]))([ \t]+|$)/;

/** A list marker needs a space or tab after it, so typing `-` alone does not start a list yet. */
const isListItem = (match: RegExpExecArray): boolean => (match[4] ?? "") !== "";

/** A task's box at the start of an item's text, then the spaces or tabs before its text. */
const TASK_BOX = /^\[([ xX-])\]([ \t]+|$)/;

/**
 * The characters a task's box holds for each state, the first being the one
 * Kushi writes. TASK_BOX accepts exactly these.
 */
const BOX_CHARS: Readonly<Record<TaskState, readonly [string, ...string[]]>> = {
  open: [" "],
  done: ["x", "X"],
  cancelled: ["-"],
};

const STATES: readonly TaskState[] = ["open", "done", "cancelled"];

/** The state of a task, as the one character in its box says. */
const taskStateOf = (inside: string | undefined): TaskState =>
  STATES.find((state) => inside !== undefined && BOX_CHARS[state].includes(inside)) ??
  panic(`a task box holds ${JSON.stringify(inside)}, which TASK_BOX should not accept`);

/** The character Kushi writes in a task's box for `state`. */
export const boxCharOf = (state: TaskState): string => BOX_CHARS[state][0];

const LEADING_WHITESPACE = /^[ \t]*/;

/** The width of `indent` in columns, a tab counting as one level (`unit` columns). */
const columnsOf = (indent: string, unit: number): number => {
  let columns = 0;
  for (const char of indent) columns += char === "\t" ? unit : 1;
  return columns;
};

/** Notes indented by four spaces per level, rather than two. */
const WIDE_INDENT_UNIT = 4;

/**
 * How many columns one level of list indent is in `lines`: four when every
 * list item indented with spaces is indented by a multiple of four, else
 * two (`DEFAULT_INDENT_UNIT`). So notes indented by two or by four spaces
 * both nest one level per step, and items under `1. ` indented by three
 * fall between levels and round down. A tab is one level whatever the unit.
 * Lines in a block (`blocks`, from `scanBlocks`) are not list items, so a
 * code block or the frontmatter's `  - tag` never sets the unit.
 */
export const listIndentUnit = (
  lines: readonly string[],
  blocks: readonly (BlockLine | undefined)[] = [],
): number => {
  let wide = false;
  for (const [index, text] of lines.entries()) {
    if (blocks[index] !== undefined) continue;
    const match = LIST_ITEM.exec(text);
    if (match === null || !isListItem(match)) continue;
    const indent = match[1] ?? "";
    if (indent === "" || indent.includes("\t")) continue;
    if (indent.length % WIDE_INDENT_UNIT !== 0) return DEFAULT_INDENT_UNIT;
    wide = true;
  }
  return wide ? WIDE_INDENT_UNIT : DEFAULT_INDENT_UNIT;
};

/**
 * Where a heading's opening mark (its indent, `#`s and the spaces after
 * them) ends, or undefined when `text` is not a heading.
 */
export const headingMarkEnd = (text: string): number | undefined =>
  HEADING_OPENING.exec(text)?.[0].length;

/**
 * Where a list item's opening mark (its quote marks if it is quoted, indent,
 * marker, the task's box if any, and the spaces after them) ends, or
 * undefined when `text` is neither a task nor an unordered list item. An
 * ordered item's number is drawn as written, so it has no opening mark.
 */
const listMarkEnd = (text: string): number | undefined => {
  const from = quoteMarksOf(text)?.spans.at(-1)?.to ?? 0;
  const marks = listMarksOf(text, from);
  if (marks === undefined) return undefined;
  if (marks.task !== undefined) return marks.task.textFrom;
  return marks.ordered ? undefined : marks.contentFrom;
};

/**
 * Where a line's opening mark ends, or undefined when it has none. An
 * opening mark hangs outside the text, drawn as something else (a heading's
 * level marker, a task's box, an unordered item's bullet), and shows as its
 * raw source while the caret is at the line's start: a heading's `#`s and
 * the spaces after them, or a list item's indent, marker, box and spaces.
 * Only the line's own text is read, so a line in a block (a code block or
 * the frontmatter) is not told apart: `openingMarkEnd` in opening-mark.ts
 * is the one that knows the note.
 */
export const textOpeningMarkEnd = (text: string): number | undefined =>
  headingMarkEnd(text) ?? listMarkEnd(text);

/** The marks a list item starts with, as `listMarksOf` reads them. */
type ListMarks = {
  /** The indent before the marker. */
  readonly indent: string;
  /** The marker itself: `-`, `*`, `+`, or the number and its `.` or `)`. */
  readonly marker: TextRange;
  readonly ordered: boolean;
  /** Where the item's content starts, after the spaces that follow the marker. */
  readonly contentFrom: number;
  /** The task's box when the content starts with one, and where its text starts after it. */
  readonly task?: { readonly box: TextRange; readonly state: TaskState; readonly textFrom: number };
};

/**
 * The list item marks `text` has from `from` on (after its quote marks, if
 * any), or undefined when that part is not a list item. The one place a
 * list marker and a task's box are parsed.
 */
const listMarksOf = (text: string, from: number): ListMarks | undefined => {
  const list = LIST_ITEM.exec(text.slice(from));
  if (list === null || !isListItem(list)) return undefined;
  const indent = list[1] ?? "";
  const markerFrom = from + indent.length;
  const marker = { from: markerFrom, to: markerFrom + (list[2] ?? list[3] ?? "").length };
  const contentFrom = from + list[0].length;
  const marks = { indent, marker, ordered: list[3] !== undefined, contentFrom };
  const box = TASK_BOX.exec(text.slice(contentFrom));
  if (box === null) return marks;
  return {
    ...marks,
    task: {
      box: { from: contentFrom, to: contentFrom + 3 },
      state: taskStateOf(box[1]),
      textFrom: contentFrom + box[0].length,
    },
  };
};

/**
 * The `|`s of a table row that separate its cells: not escaped and not inside
 * a code span. None when `text` is not a table row.
 */
const tableBars = (text: string, ranges: readonly StyledRange[]): TextRange[] => {
  if (!TABLE_ROW.test(text)) return [];
  const inCode = (index: number) =>
    ranges.some((range) => range.style === "code" && range.from < index && index < range.to);
  const bars: TextRange[] = [];
  for (let index = text.indexOf("|"); index !== -1; index = text.indexOf("|", index + 1)) {
    if (text[index - 1] !== "\\" && !inCode(index)) bars.push({ from: index, to: index + 1 });
  }
  return bars;
};

/** Where describing a line collects the file embeds `inlineSpans` finds (`LineDescription.fileEmbeds`). */
type FileEmbeds = Embed[];

/**
 * The spans of `text[from, to)` with its inline styles, cut wherever a mark
 * or a styled range starts or ends. None when the range is empty.
 */
const inlineSpans = (text: string, from: number, to: number, found: FileEmbeds): Span[] => {
  const parsed = parseInline(text, from, to);
  found.push(...parsed.fileEmbeds);
  const { ranges, links, embeds } = parsed;
  // A | in a link's source (its destination or title) is part of the link, not a table mark.
  const inLinkSource = (bar: TextRange) =>
    links.some(
      (link) =>
        link.from <= bar.from &&
        bar.to <= link.to &&
        !(link.text.from <= bar.from && bar.to <= link.text.to),
    );
  const inEmbed = (bar: TextRange) =>
    embeds.some((embed) => embed.from <= bar.from && bar.to <= embed.to);
  const bars = tableBars(text, ranges).filter((bar) => !inLinkSource(bar) && !inEmbed(bar));
  const marks = [...bars, ...embeds];
  const cuts = new Set([from, to]);
  for (const range of [...ranges, ...parsed.marks, ...marks]) cuts.add(range.from).add(range.to);
  const separators = links.flatMap((link) => (link.kind === "internal" ? link.separators : []));
  for (const range of [...links.map((link) => link.text), ...separators]) {
    cuts.add(range.from).add(range.to);
  }
  const points = [...cuts].toSorted((a, b) => a - b);
  const outermostFirst = ranges.toSorted((a, b) => a.from - b.from || b.to - a.to);
  const spans: Span[] = [];
  for (const [index, start] of points.slice(0, -1).entries()) {
    const end = points[index + 1] ?? to;
    const inside = (range: TextRange) => range.from <= start && end <= range.to;
    const styles = new Set(outermostFirst.filter(inside).map((range) => range.style));
    const link = links.find(inside);
    const embed = embeds.find(inside);
    const inlineMark = parsed.marks.find(inside);
    if (inlineMark !== undefined) {
      const { styled } = inlineMark;
      const span: Span = { from: start, to: end, role: "inline-mark", styles: [...styles], styled };
      spans.push(link === undefined ? span : { ...span, link });
      continue;
    }
    const role = marks.some(inside)
      ? "mark"
      : link !== undefined && !inside(link.text)
        ? "link-mark"
        : separators.some(inside)
          ? "link-separator"
          : "text";
    const span: Span = { from: start, to: end, role, styles: [...styles] };
    spans.push(
      link !== undefined ? { ...span, link } : embed !== undefined ? { ...span, embed } : span,
    );
  }
  return spans;
};

/** The whole line as one span of `role`, or none when it is empty. */
const wholeLine = (text: string, role: SpanRole): Span[] =>
  text === "" ? [] : [{ from: 0, to: text.length, role, styles: [] }];

/**
 * A frontmatter property's name, as YAML writes a mapping key: after any
 * indent (and a `- ` for a mapping in a sequence), up to the `:` that is
 * followed by a space, a tab or the end of the line.
 */
const PROPERTY_NAME = /^([ \t]*(?:-[ \t]+)?)([^ \t#:-][^:]*?|-[^ \t:][^:]*?):(?=[ \t]|$)/;

/**
 * A frontmatter content line, shown as written: its property name, if it has
 * one, is a faint `mark` and everything else is `text`. Nothing is parsed
 * as Markdown.
 */
const propertySpans = (text: string): Span[] => {
  const match = PROPERTY_NAME.exec(text);
  if (match === null) return wholeLine(text, "text");
  const from = match[1]?.length ?? 0;
  const to = from + (match[2]?.length ?? 0);
  const spans: Span[] = [];
  if (from > 0) spans.push({ from: 0, to: from, role: "text", styles: [] });
  spans.push({ from, to, role: "mark", styles: [] });
  if (to < text.length) spans.push({ from: to, to: text.length, role: "text", styles: [] });
  return spans;
};

/**
 * How to draw the line `text`. `indentUnit` is the note's list indent, from
 * `listIndentUnit`; it only sets which level an indented list line is on.
 * `block` is the block `scanBlocks` found the line in, if any.
 */
export const describeLine = (
  text: string,
  indentUnit: number = DEFAULT_INDENT_UNIT,
  block?: BlockLine,
): LineDescription => {
  const found: FileEmbeds = [];
  const shape = describeShape(text, indentUnit, block, found);
  const description = found.length === 0 ? shape : { ...shape, fileEmbeds: found };
  return spansAreEmbedsOnly(text, description) ? { ...description, embedOnly: true } : description;
};

/** The embeds of a line, in the order they are written. */
export const embedsOf = (description: LineDescription): Embed[] =>
  description.spans.flatMap((span) => (span.embed === undefined ? [] : [span.embed]));

/** Whether the spans `description` finds in `text` are at least one embed, and nothing but whitespace besides. */
const spansAreEmbedsOnly = (text: string, description: LineDescription): boolean =>
  description.spans.some((span) => span.embed !== undefined) &&
  description.spans.every(
    (span) => span.embed !== undefined || BLANK.test(text.slice(span.from, span.to)),
  );

/** How to draw the line `text`, short of telling whether it holds embeds only. */
const describeShape = (
  text: string,
  indentUnit: number,
  block: BlockLine | undefined,
  found: FileEmbeds,
): LineDescription => {
  if (block !== undefined) {
    const spans =
      block.part !== "content"
        ? wholeLine(text, "mark")
        : block.block === "frontmatter"
          ? propertySpans(text)
          : wholeLine(text, "text");
    return { kind: block.block, part: block.part, spans };
  }
  if (BLANK.test(text)) return { kind: "blank", spans: wholeLine(text, "text") };
  if (DIVIDER.test(text)) return { kind: "divider", spans: wholeLine(text, "mark") };
  if (text.includes("|") && TABLE_DELIMITER_ROW.test(text)) {
    return { kind: "body", spans: wholeLine(text, "mark") };
  }
  const markEnd = headingMarkEnd(text);
  if (markEnd !== undefined) {
    // The opening mark without its indent and spaces is just its one to six #s.
    const hashes = text.slice(0, markEnd).trim().length;
    const level = LEVELS[hashes - 1] ?? panic(`a heading opens with ${hashes} #s`);
    const closing = HEADING_CLOSING.exec(text.slice(markEnd));
    const closingFrom =
      closing === null ? text.length : markEnd + closing.index + closing[0].indexOf("#");
    const closingTo = closingFrom + (closing?.[1]?.length ?? 0);
    const closingSpans: Span[] = [];
    if (closingTo > closingFrom) {
      closingSpans.push({ from: closingFrom, to: closingTo, role: "mark", styles: [] });
    }
    if (text.length > closingTo) {
      closingSpans.push({ from: closingTo, to: text.length, role: "text", styles: [] });
    }
    return {
      kind: "heading",
      level,
      spans: [
        { from: 0, to: markEnd, role: "heading-mark", styles: [] },
        ...inlineSpans(text, markEnd, closingFrom, found),
        ...closingSpans,
      ],
    };
  }
  const quote = quoteMarksOf(text);
  if (quote !== undefined) return describeQuote(text, quote, indentUnit, found);
  return (
    describeListLine(text, 0, indentUnit, found) ?? {
      kind: "body",
      spans: inlineSpans(text, 0, text.length, found),
    }
  );
};

/** A line's quote marks: how many `>`s it opens with, and their spans. */
type QuoteMarks = { readonly depth: number; readonly spans: readonly Span[] };

/** Up to three spaces of indent and a quote's first `>`. */
const QUOTE_OPENING = /^ {0,3}>/;

/** A space or tab after a quote's `>`, then the next `>`, either of them optional. */
const QUOTE_NEXT = /^([ \t]?)(>?)/;

/**
 * The quote marks `text` opens with, or undefined when it is not a quote.
 * Each `>` (the first with the indent before it) is a `line-mark` hanging at
 * its own level, and the space or tab after it a `hanging-space`.
 */
const quoteMarksOf = (text: string): QuoteMarks | undefined => {
  const opening = QUOTE_OPENING.exec(text);
  if (opening === null) return undefined;
  let depth = 1;
  let at = opening[0].length;
  const spans: Span[] = [{ from: 0, to: at, role: "line-mark", styles: [], hangLevel: depth }];
  for (;;) {
    const [, space = "", next = ""] = QUOTE_NEXT.exec(text.slice(at)) ?? [];
    if (space !== "") {
      spans.push({ from: at, to: at + 1, role: "hanging-space", styles: [], hangLevel: depth });
      at += 1;
    }
    if (next === "") return { depth, spans };
    depth += 1;
    spans.push({ from: at, to: at + 1, role: "line-mark", styles: [], hangLevel: depth });
    at += 1;
  }
};

/**
 * How to draw a quote line: its marks, then a list line or the quote's
 * text. A heading or divider inside a quote is drawn as quote text.
 */
const describeQuote = (
  text: string,
  quote: QuoteMarks,
  indentUnit: number,
  found: FileEmbeds,
): LineDescription => {
  const contentFrom = quote.spans.at(-1)?.to ?? panic("a quote has no marks");
  const list = describeListLine(text, contentFrom, indentUnit, found);
  if (list !== undefined) {
    return { ...list, quoteDepth: quote.depth, spans: [...quote.spans, ...list.spans] };
  }
  return {
    kind: "quote",
    depth: quote.depth,
    spans: [...quote.spans, ...inlineSpans(text, contentFrom, text.length, found)],
  };
};

/** A line in a list: one that starts an item, or one that continues an item above it. */
export type ListLine = Extract<
  LineDescription,
  { kind: "list-item" | "task" | "list-continuation" }
>;

/** A line that starts a list item: a list item or a task. */
export type ItemLine = Extract<LineDescription, { kind: "list-item" | "task" }>;

export const isItemLine = (description: LineDescription): description is ItemLine =>
  description.kind === "list-item" || description.kind === "task";

export const isListLine = (description: LineDescription): description is ListLine =>
  isItemLine(description) || description.kind === "list-continuation";

/**
 * How to draw `text` from `from` on (after its quote marks, if any) when
 * that part is a list item or continues one, or undefined when it is
 * neither. Its spans start at `from`.
 */
const describeListLine = (
  text: string,
  from: number,
  indentUnit: number,
  found: FileEmbeds,
): ListLine | undefined => {
  const rest = text.slice(from);
  const marks = listMarksOf(text, from);
  if (marks !== undefined) {
    const { marker, ordered, contentFrom, task } = marks;
    const level = Math.floor(columnsOf(marks.indent, indentUnit) / indentUnit) + 1;
    if (task !== undefined) {
      const { box, state, textFrom } = task;
      const spans: Span[] = [{ from, to: box.to, role: "task-mark", styles: [] }];
      if (textFrom > box.to) {
        spans.push({ from: box.to, to: textFrom, role: "hanging-space", styles: [] });
      }
      return {
        kind: "task",
        state,
        ordered,
        level,
        marker,
        box,
        spans: [...spans, ...inlineSpans(text, textFrom, text.length, found)],
      };
    }
    return {
      kind: "list-item",
      ordered,
      level,
      marker,
      spans: [
        { from, to: marker.to, role: ordered ? "line-mark" : "bullet-mark", styles: [] },
        { from: marker.to, to: contentFrom, role: "hanging-space", styles: [] },
        ...inlineSpans(text, contentFrom, text.length, found),
      ],
    };
  }
  const indent = LEADING_WHITESPACE.exec(rest)?.[0] ?? "";
  const columns = columnsOf(indent, indentUnit);
  // An item's text starts at least two columns in (`- `), so a continuation does too.
  // Outside a quote a line of whitespace alone is blank; inside one it is quote text.
  if (columns < 2 || indent.length === rest.length) return undefined;
  return {
    kind: "list-continuation",
    // The deepest item whose text starts at or before this line's: (level - 1) units, then `- `.
    level: Math.floor((columns - 2) / indentUnit) + 1,
    spans: [
      { from, to: from + indent.length, role: "hanging-space", styles: [] },
      ...inlineSpans(text, from + indent.length, text.length, found),
    ],
  };
};
