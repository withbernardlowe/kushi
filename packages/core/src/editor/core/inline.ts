import { isImagePath } from "../../core/vault/index.ts";

/**
 * Inline Markdown on one line: code spans (`` ` ``), links (`[text](url)`,
 * bare `http(s)://` URLs and internal `[[note]]` links), emphasis (`*`,
 * `**`), highlight (`==`) and
 * strikethrough (`~~`), found with CommonMark's rules (with the CJK-friendly
 * emphasis amendment) but never across lines. Code spans come first, then
 * links, then the emphasis-like pairs.
 * Characters that do not form a closed pair stay plain text.
 */

/** How a range of a line is styled. */
export type InlineStyle = "strong" | "em" | "code" | "highlight" | "strike" | "link";

/** A range `[from, to)` of a line's text, in UTF-16 code units. */
export type TextRange = { readonly from: number; readonly to: number };

/** A styled range, its delimiters included. */
export type StyledRange = TextRange & { readonly style: InlineStyle };

/** A delimiter of a closed pair, and the styled range the pair makes, its delimiters included. */
export type InlineMark = TextRange & { readonly styled: TextRange };

/**
 * A link. `from` and `to` cover all of it. What is neither its text nor
 * inside it is its source, drawn only while the link is expanded.
 *
 * - `external`: `[text](destination "title")`, whose source is `[` and
 *   `](destination "title")`, or a bare URL, whose text and destination are
 *   the whole link.
 * - `internal`: `[[note]]`, `[[note#heading]]` or `[[note|alias]]`, whose
 *   source is `[[`, `]]` and, with an alias, `note|`.
 */
export type Link = ExternalLink | InternalLink;

type LinkParts = TextRange & {
  /** What the link shows while collapsed. */
  readonly text: TextRange;
  /** Where it points, as written: the URL (`<` `>` included), or the note and heading. */
  readonly destination: TextRange;
};

export type ExternalLink = LinkParts & {
  readonly kind: "external";
  /** The destination with its `<` `>` and backslash escapes removed. */
  readonly url: string;
  /**
   * Where the URL ends in the line: before the destination's closing `>`
   * when it is written in `<` `>`, else at the destination's end. Editing
   * the link puts the caret here.
   */
  readonly urlEnd: number;
};

export type InternalLink = LinkParts & {
  readonly kind: "internal";
  /**
   * The part of the destination that names the file, which a link resolver
   * looks up: without headings, or the `\` a table needs before an alias's
   * `|`. Empty for a heading in the same note, `[[#heading]]`.
   */
  readonly file: TextRange;
  /**
   * The `#`s in its text between the note and its headings, drawn as ` › `
   * while the link is collapsed. None when it shows an alias.
   */
  readonly separators: readonly TextRange[];
};

/**
 * An embed (嵌入): a file drawn in the note, below its line. `from` and
 * `to` cover its whole source, which is drawn as one faint mark.
 *
 * - `wiki`: `![[destination]]`, `![[destination|…]]` or
 *   `![[destination#…]]`, whose destination names an image (see
 *   `isImagePath`). Its source is `![[` up to `]]`.
 * - `markdown`: `![alt](destination "title")` whose destination is a path
 *   naming an image. Its source is all of it.
 * - `web`: `![alt](destination)` whose destination has a scheme, such as
 *   `https://…`, whatever its extension. Which schemes load is up to the view.
 */
export type Embed = TextRange & {
  readonly kind: "embed";
  readonly syntax: "wiki" | "markdown" | "web";
  /**
   * Where it points, as written: what is between `![[` and a `|`, `#` or the
   * `]]`, or between the `(` and the title or `)`, `<` `>` included.
   */
  readonly destination: TextRange;
  /**
   * The destination's text, which a link resolver looks up, or the URL of a
   * web image: for `markdown` and `web`, without its `<` `>` and backslash
   * escapes (`%XX` is left for the resolver).
   */
  readonly target: string;
  /**
   * The size written after the last `|` of `![[…]]` or of the alt text of
   * `![alt](…)`, if what follows it is one (see `parseImageSize`).
   */
  readonly size?: ImageSize;
};

/**
 * The size an embed asks its image to be drawn at, in CSS pixels: a width,
 * the height then following the image's own proportions, or both.
 */
export type ImageSize = { readonly width: number; readonly height?: number };

/** What inline parsing found: the styled ranges, their delimiters, the links and the embeds. */
export type Inline = {
  readonly ranges: readonly StyledRange[];
  readonly marks: readonly InlineMark[];
  readonly links: readonly Link[];
  readonly embeds: readonly Embed[];
  /**
   * The `![[ ]]` of files other than images (a note, a PDF): not drawn as
   * embeds yet, so their text is parsed as if they were not there, but
   * found all the same, as what a move rewrites points to files. None
   * overlaps a code span or a link.
   */
  readonly fileEmbeds: readonly Embed[];
};

/** The characters whose runs open and close emphasis-like pairs. */
type DelimiterChar = "*" | "=" | "~";

/**
 * Styles of the pairs `=` and `~` form. Unlike `*`, they pair only as runs
 * of exactly two (`==`, `~~`); a run of another length is plain text.
 */
const PAIRED_STYLES: Readonly<Record<Exclude<DelimiterChar, "*">, InlineStyle>> = {
  "=": "highlight",
  "~": "strike",
};

/** A run of `*`, `==` or `~~` that may open or close a pair. */
type Delimiter = {
  readonly char: DelimiterChar;
  /** Where its unused `*`s start; closing uses them from the left. */
  from: number;
  /** How many of its `*`s are unused; opening uses them from the right. */
  length: number;
  readonly originalLength: number;
  readonly canOpen: boolean;
  readonly canClose: boolean;
  removed: boolean;
};

const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;
const WHITESPACE = /\s/u;
const PUNCTUATION = /[\p{P}\p{S}]/u;
const ASCII_ALPHANUMERIC = /[0-9A-Za-z]/;

/** The code point that ends right before `index`, or "" at the start of the line. */
const charBefore = (text: string, index: number): string => {
  if (index <= 0) return "";
  const low = text.charCodeAt(index - 1);
  const start = low >= 0xdc00 && low <= 0xdfff && index >= 2 ? index - 2 : index - 1;
  return String.fromCodePoint(text.codePointAt(start) ?? 0);
};

/** The code point that starts at `index`, or "" at the end of the line. */
const charAt = (text: string, index: number): string =>
  index >= text.length ? "" : String.fromCodePoint(text.codePointAt(index) ?? 0);

/**
 * CJK characters as the CJK-friendly amendment defines them: East Asian Width
 * W, F or H and not a default-emoji-presentation character, or Hangul script.
 * The ranges are the amendment's own table for Unicode 18 (its `ranges.md`),
 * as inclusive code point ranges, since JavaScript regular expressions have
 * no East Asian Width property.
 */
const CJK_RANGES: readonly (readonly [number, number])[] = [
  [0x1100, 0x11ff],
  [0x20a9, 0x20a9],
  [0x2329, 0x232a],
  [0x2630, 0x2637],
  [0x268a, 0x268f],
  [0x2e80, 0x2e99],
  [0x2e9b, 0x2ef3],
  [0x2f00, 0x2fd5],
  [0x2ff0, 0x303e],
  [0x3041, 0x3096],
  [0x3099, 0x30ff],
  [0x3105, 0x312f],
  [0x3131, 0x318e],
  [0x3190, 0x31e5],
  [0x31ef, 0x321e],
  [0x3220, 0x3247],
  [0x3250, 0xa48c],
  [0xa490, 0xa4c6],
  [0xa960, 0xa97c],
  [0xac00, 0xd7a3],
  [0xd7b0, 0xd7c6],
  [0xd7cb, 0xd7fb],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe52],
  [0xfe54, 0xfe66],
  [0xfe68, 0xfe6b],
  [0xff01, 0xffbe],
  [0xffc2, 0xffc7],
  [0xffca, 0xffcf],
  [0xffd2, 0xffd7],
  [0xffda, 0xffdc],
  [0xffe0, 0xffe6],
  [0xffe8, 0xffee],
  [0x16fe0, 0x16fe4],
  [0x16ff0, 0x16ff6],
  [0x17000, 0x18cda],
  [0x18cff, 0x18d20],
  [0x18d80, 0x18df2],
  [0x18e00, 0x19191],
  [0x191a0, 0x191d2],
  [0x1aff0, 0x1aff3],
  [0x1aff5, 0x1affb],
  [0x1affd, 0x1affe],
  [0x1b000, 0x1b128],
  [0x1b132, 0x1b132],
  [0x1b150, 0x1b152],
  [0x1b155, 0x1b155],
  [0x1b164, 0x1b168],
  [0x1b170, 0x1b2fb],
  [0x1d300, 0x1d356],
  [0x1d360, 0x1d376],
  [0x1f1ae, 0x1f1ae],
  [0x1f200, 0x1f200],
  [0x1f202, 0x1f202],
  [0x1f210, 0x1f219],
  [0x1f21b, 0x1f22e],
  [0x1f230, 0x1f231],
  [0x1f237, 0x1f237],
  [0x1f23b, 0x1f23b],
  [0x1f240, 0x1f248],
  [0x1f260, 0x1f265],
  [0x1f7da, 0x1f7da],
  [0x20000, 0x3fffd],
];
/** Variation selectors that may follow a CJK or punctuation character (U+FE0F is the emoji one). */
const NON_EMOJI_VARIATION_SELECTOR = /[︀-︎]/;
/** Selectors in the Variation Selectors Supplement block, used after ideographs. */
const IDEOGRAPHIC_VARIATION_SELECTOR = /[\u{E0100}-\u{E01EF}]/u;

/** The start and end of the line count as whitespace. */
const isWhitespace = (char: string) => char === "" || WHITESPACE.test(char);
const isPunctuation = (char: string) => PUNCTUATION.test(char);
const isCjk = (char: string): boolean => {
  const code = char.codePointAt(0);
  return code !== undefined && CJK_RANGES.some(([low, high]) => low <= code && code <= high);
};

/**
 * A run of `char`s from `from` to `to`, with CommonMark's flanking rules as
 * amended by the CJK-friendly emphasis spec
 * (https://github.com/tats-u/markdown-cjk-friendly): punctuation next to a
 * delimiter stops it flanking only when neither neighbour is a CJK character,
 * so `：*斜體。*角色` and `**「粗體」**中文` work. A variation selector after
 * the preceding character is skipped to find its base character.
 *
 * One deliberate difference from both: a run between two ASCII letters or
 * digits, as in `2*3*4`, neither opens nor closes, so arithmetic stays plain
 * text. The amendment never changes the ASCII-only case, so the two rules
 * do not interact.
 */
const classifyDelimiterRun = (
  text: string,
  char: DelimiterChar,
  from: number,
  to: number,
): Delimiter => {
  const before = charBefore(text, from);
  const base = NON_EMOJI_VARIATION_SELECTOR.test(before)
    ? charBefore(text, from - before.length)
    : before;
  const after = charAt(text, to);
  const nextToCjk = isCjk(base) || isCjk(after);
  // The amendment's definitions, simplified as in its implementers' tips.
  const leftFlanking =
    !isWhitespace(after) &&
    (!isPunctuation(after) ||
      isWhitespace(before) ||
      isPunctuation(base) ||
      nextToCjk ||
      IDEOGRAPHIC_VARIATION_SELECTOR.test(before));
  const rightFlanking =
    !isWhitespace(before) &&
    (!isPunctuation(base) || isWhitespace(after) || isPunctuation(after) || nextToCjk);
  const insideWord = ASCII_ALPHANUMERIC.test(before) && ASCII_ALPHANUMERIC.test(after);
  return {
    char,
    from,
    length: to - from,
    originalLength: to - from,
    canOpen: leftFlanking && !insideWord,
    canClose: rightFlanking && !insideWord,
    removed: false,
  };
};

/** Where the run of `char` starting at `from` ends. */
const runEnd = (text: string, from: number, char: string): number => {
  let end = from;
  while (text[end] === char) end += 1;
  return end;
};

/** The end of the closing backtick run of exactly `length`, searching from `from`. */
const codeSpanEnd = (text: string, from: number, length: number): number | undefined => {
  for (let index = text.indexOf("`", from); index !== -1; index = text.indexOf("`", index)) {
    const end = runEnd(text, index, "`");
    if (end - index === length) return end;
    index = end;
  }
  return undefined;
};

/**
 * CommonMark's "process emphasis": match each closer with the nearest
 * usable opener of the same character before it, `**` before `*`, and the
 * rule of three. `==` and `~~` follow the same steps; each run of them is
 * exactly two long, so the rule of three never applies to them.
 */
const matchEmphasis = (
  delimiters: Delimiter[],
  ranges: StyledRange[],
  marks: InlineMark[],
): void => {
  const openersBottom = new Map<string, number>();
  for (let closerIndex = 0; closerIndex < delimiters.length;) {
    const closer = delimiters[closerIndex];
    if (closer === undefined) break;
    if (closer.removed || !closer.canClose || closer.length === 0) {
      closerIndex += 1;
      continue;
    }
    const key = `${closer.char}${closer.originalLength % 3}${closer.canOpen}`;
    const bottom = openersBottom.get(key) ?? -1;
    let openerIndex = closerIndex - 1;
    for (; openerIndex > bottom; openerIndex -= 1) {
      const opener = delimiters[openerIndex];
      if (
        opener === undefined ||
        opener.char !== closer.char ||
        opener.removed ||
        !opener.canOpen ||
        opener.length === 0
      ) {
        continue;
      }
      if (closer.char !== "*") break;
      const sum = opener.originalLength + closer.originalLength;
      const ruleOfThree =
        (opener.canClose || closer.canOpen) &&
        sum % 3 === 0 &&
        !(opener.originalLength % 3 === 0 && closer.originalLength % 3 === 0);
      if (!ruleOfThree) break;
    }
    const opener = openerIndex > bottom ? delimiters[openerIndex] : undefined;
    if (opener === undefined) {
      openersBottom.set(key, closerIndex - 1);
      if (!closer.canOpen) closer.removed = true;
      closerIndex += 1;
      continue;
    }
    const used = opener.length >= 2 && closer.length >= 2 ? 2 : 1;
    const openEnd = opener.from + opener.length;
    const styled = { from: openEnd - used, to: closer.from + used };
    marks.push(
      { from: openEnd - used, to: openEnd, styled },
      { from: closer.from, to: closer.from + used, styled },
    );
    const style = closer.char === "*" ? (used === 2 ? "strong" : "em") : PAIRED_STYLES[closer.char];
    ranges.push({ ...styled, style });
    for (let between = openerIndex + 1; between < closerIndex; between += 1) {
      const skipped = delimiters[between];
      if (skipped !== undefined) skipped.removed = true;
    }
    opener.length -= used;
    closer.from += used;
    closer.length -= used;
    if (closer.length === 0) closerIndex += 1;
  }
};

/** A `[` that may open a link. */
type Bracket = {
  readonly from: number;
  /** How many emphasis delimiters came before it. */
  readonly delimiterCount: number;
  /** False once a link closed after it: links do not contain links. */
  active: boolean;
};

/**
 * The part of a link after its text, `(destination "title")`, starting at
 * the `(` at `from` and ending before `to`; undefined when there is none.
 * As CommonMark has it, except that it never spans lines.
 */
const linkTail = (
  text: string,
  from: number,
  to: number,
): { destination: TextRange; url: string; urlEnd: number; end: number } | undefined => {
  if (text[from] !== "(") return undefined;
  const skipSpaces = (index: number) => {
    let next = index;
    while (next < to && (text[next] === " " || text[next] === "\t")) next += 1;
    return next;
  };
  let index = skipSpaces(from + 1);
  const destinationFrom = index;
  if (text[index] === "<") {
    index += 1;
    while (index < to && text[index] !== ">") {
      if (text[index] === "<") return undefined;
      index += text[index] === "\\" && index + 1 < to ? 2 : 1;
    }
    if (index >= to) return undefined;
    index += 1;
  } else {
    let depth = 0;
    while (index < to) {
      const char = text[index] ?? "";
      if (char === "\\" && ASCII_PUNCTUATION.test(text[index + 1] ?? "")) {
        index += 2;
        continue;
      }
      if (char <= " " || char === "\u007f") break;
      if (char === "(") depth += 1;
      if (char === ")") {
        if (depth === 0) break;
        depth -= 1;
      }
      index += 1;
    }
    if (depth !== 0) return undefined;
  }
  const destination = { from: destinationFrom, to: index };
  const afterDestination = skipSpaces(index);
  index = afterDestination;
  const opener = text[index];
  if (afterDestination > destination.to && (opener === '"' || opener === "'" || opener === "(")) {
    const closer = opener === "(" ? ")" : opener;
    index += 1;
    while (index < to && text[index] !== closer) {
      if (opener === "(" && text[index] === "(") return undefined;
      index += text[index] === "\\" && index + 1 < to ? 2 : 1;
    }
    if (index >= to) return undefined;
    index = skipSpaces(index + 1);
  }
  if (text[index] !== ")") return undefined;
  const raw = text.slice(destination.from, destination.to);
  const wrapped = raw.startsWith("<");
  const unwrapped = wrapped ? raw.slice(1, -1) : raw;
  const url = unwrapped.replaceAll(/\\([!-/:-@[-`{-~])/g, "$1");
  const urlEnd = wrapped ? destination.to - 1 : destination.to;
  return { destination, url, urlEnd, end: index + 1 };
};

const BARE_URL_START = /^https?:\/\/./;
/** Characters a bare URL stops before. */
const BARE_URL_STOP = /[\s<\]]/u;
/** Trailing characters that end the sentence rather than the URL. */
const BARE_URL_TRAILING = /[.,:;!?*_~'"]/;

/**
 * Where the bare URL starting at `from` ends, or undefined when none starts
 * there. A bare URL starts with `http://` or `https://` (not right after an
 * ASCII letter or digit) and runs to a space; full-width punctuation ends it,
 * and trailing punctuation, or a `)` without its `(`, is left out. A URL
 * right after `](` is the destination of a link still being typed, so it
 * stays plain text until the link's `)` makes it a link.
 */
const bareUrlEnd = (text: string, from: number, to: number): number | undefined => {
  if (ASCII_ALPHANUMERIC.test(charBefore(text, from))) return undefined;
  if (/\]\(<?$/.test(text.slice(Math.max(0, from - 3), from))) return undefined;
  if (!BARE_URL_START.test(text.slice(from, Math.min(to, from + 9)))) return undefined;
  let end = from;
  while (end < to) {
    const char = charAt(text, end);
    if (BARE_URL_STOP.test(char) || (isPunctuation(char) && isCjk(char))) break;
    end += char.length;
  }
  for (;;) {
    const last = text[end - 1] ?? "";
    if (BARE_URL_TRAILING.test(last)) {
      end -= 1;
    } else if (last === ")") {
      const url = text.slice(from, end);
      if (url.split("(").length >= url.split(")").length) break;
      end -= 1;
    } else {
      break;
    }
  }
  const scheme = text.indexOf("//", from) + 2;
  return end > scheme ? end : undefined;
};

/**
 * The internal link `[[destination]]` or `[[destination|alias]]` starting
 * at `from`, or undefined when none does: its `]]` must follow on the line,
 * with no `[` or `]` before it, and it must show some text. Nothing inside
 * it is parsed.
 */
const internalLink = (text: string, from: number, to: number): InternalLink | undefined => {
  const close = text.indexOf("]]", from + 2);
  if (close === -1 || close + 2 > to) return undefined;
  const inside = text.slice(from + 2, close);
  if (/[[\]]/.test(inside)) return undefined;
  const bar = inside.indexOf("|");
  const destination = { from: from + 2, to: bar === -1 ? close : from + 2 + bar };
  // A heading in the same note, [[#heading]], shows without its #: a
  // leading › with no note before it would read as a stray mark. Beyond the
  // spec, which only names [[note#heading]]; kept on purpose.
  const shown =
    bar !== -1
      ? { from: destination.to + 1, to: close }
      : text[destination.from] === "#"
        ? { from: destination.from + 1, to: close }
        : destination;
  if (shown.to === shown.from) return undefined;
  const separators: TextRange[] = [];
  if (bar === -1) {
    for (
      let at = text.indexOf("#", shown.from);
      at !== -1 && at < close;
      at = text.indexOf("#", at + 1)
    ) {
      separators.push({ from: at, to: at + 1 });
    }
  }
  const named = /^[^#]*/.exec(text.slice(destination.from, destination.to))?.[0] ?? "";
  // `\|` is how a table's cell writes a `|`; no file's name ends in a `\`.
  const escaped = bar !== -1 && named.endsWith("\\");
  const file = {
    from: destination.from,
    to: destination.from + named.length - (escaped ? 1 : 0),
  };
  return { kind: "internal", from, to: close + 2, text: shown, destination, file, separators };
};

/**
 * The size `text` writes, as Obsidian does after an embed's `|`: `300` for
 * a width, `300x200` for a width and a height, in whole pixels above zero.
 * Anything else (`abc`, `300px`, ` 300`) is no size, and undefined; Obsidian
 * takes such text as the image's alternative text.
 */
const parseImageSize = (text: string): ImageSize | undefined => {
  const found = /^([1-9]\d*)(?:x([1-9]\d*))?$/.exec(text);
  if (found === null) return undefined;
  const width = Number(found[1]);
  return found[2] === undefined ? { width } : { width, height: Number(found[2]) };
};

/**
 * The size written after the last `|` of `text`, the inside of `![[…]]` or
 * the alt text of `![alt](…)`, as an object to spread into an embed: empty
 * without one.
 */
const sizeAfterBar = (text: string): { readonly size?: ImageSize } => {
  const bar = text.lastIndexOf("|");
  const size = bar === -1 ? undefined : parseImageSize(text.slice(bar + 1));
  return size === undefined ? {} : { size };
};

/**
 * The embed `![[destination]]` starting at the `!` at `from`, or undefined
 * when none does: its `]]` must follow on the line with no `[` or `]` before
 * it. Its destination may name any file; only one naming an image is drawn
 * (see `parseInline`). What follows a `|` or `#` is not part of the
 * destination; what follows the last `|` is the size, if it is one.
 */
const wikiEmbed = (text: string, from: number, to: number): Embed | undefined => {
  const open = from + 3;
  const close = text.indexOf("]]", open);
  if (close === -1 || close + 2 > to) return undefined;
  const inside = text.slice(open, close);
  if (/[[\]]/.test(inside)) return undefined;
  const end = inside.search(/[|#]/);
  const target = end === -1 ? inside : inside.slice(0, end);
  return {
    kind: "embed",
    syntax: "wiki",
    from,
    to: close + 2,
    destination: { from: open, to: open + target.length },
    target,
    ...sizeAfterBar(inside),
  };
};

/** A scheme such as `https:` or `javascript:` at the start of a destination. */
export const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

/**
 * The embed `![alt](destination "title")` starting at the `!` at `from`, or
 * undefined when none does: its `](` must follow on the line with no `[` or
 * `]` in the alt text, its `(…)` must close as a link's does, and its
 * destination must be a URL with a scheme or a path naming an image. Any
 * other `![alt](…)` stays a `!` before a link. Nothing inside is parsed.
 */
const markdownEmbed = (text: string, from: number, to: number): Embed | undefined => {
  const close = text.indexOf("]", from + 2);
  if (close === -1 || close >= to) return undefined;
  if (text.slice(from + 2, close).includes("[")) return undefined;
  const tail = linkTail(text, close + 1, to);
  if (tail === undefined) return undefined;
  const web = SCHEME.test(tail.url);
  if (!web && !isImagePath(tail.url)) return undefined;
  return {
    kind: "embed",
    syntax: web ? "web" : "markdown",
    from,
    to: tail.end,
    destination: tail.destination,
    target: tail.url,
    ...sizeAfterBar(text.slice(from + 2, close)),
  };
};

/** Finds the code spans, links, embeds and emphasis in `text[from, to)`. */
export const parseInline = (text: string, from: number, to: number): Inline => {
  const ranges: StyledRange[] = [];
  const marks: InlineMark[] = [];
  const links: Link[] = [];
  const embeds: Embed[] = [];
  const fileEmbeds: Embed[] = [];
  const delimiters: Delimiter[] = [];
  const brackets: Bracket[] = [];
  const line = text.slice(0, to);
  let index = from;
  while (index < to) {
    const char = line[index];
    if (char === "\\" && ASCII_PUNCTUATION.test(line[index + 1] ?? "")) {
      index += 2;
    } else if (char === "`") {
      const openEnd = runEnd(line, index, "`");
      const closeEnd = codeSpanEnd(line, openEnd, openEnd - index);
      if (closeEnd === undefined) {
        index = openEnd;
      } else {
        const length = openEnd - index;
        const styled = { from: index, to: closeEnd };
        ranges.push({ ...styled, style: "code" });
        marks.push(
          { from: index, to: openEnd, styled },
          { from: closeEnd - length, to: closeEnd, styled },
        );
        index = closeEnd;
      }
    } else if (char === "*") {
      const end = runEnd(line, index, "*");
      delimiters.push(classifyDelimiterRun(line, "*", index, end));
      index = end;
    } else if (char === "=" || char === "~") {
      const end = runEnd(line, index, char);
      if (end - index === 2) delimiters.push(classifyDelimiterRun(line, char, index, end));
      index = end;
    } else if (char === "!" && line.startsWith("[[", index + 1)) {
      const embed = wikiEmbed(line, index, to);
      if (embed === undefined || !isImagePath(embed.target)) {
        // Any other file's embed stays plain text for now, its inside parsed as such.
        if (embed !== undefined) fileEmbeds.push(embed);
        index += 1;
        continue;
      }
      embeds.push(embed);
      index = embed.to;
    } else if (char === "!" && line[index + 1] === "[") {
      const embed = markdownEmbed(line, index, to);
      if (embed === undefined) {
        index += 1;
        continue;
      }
      embeds.push(embed);
      // Like a link, an embed is never inside a link's text.
      for (const earlier of brackets) earlier.active = false;
      index = embed.to;
    } else if (char === "[" && line[index + 1] === "[" && line[index - 1] !== "!") {
      const link = internalLink(line, index, to);
      if (link === undefined) {
        brackets.push({ from: index, delimiterCount: delimiters.length, active: true });
        index += 1;
        continue;
      }
      links.push(link);
      ranges.push({ from: link.from, to: link.to, style: "link" });
      // Links do not contain links: no earlier [ may open one around it.
      for (const earlier of brackets) earlier.active = false;
      index = link.to;
    } else if (char === "[") {
      brackets.push({ from: index, delimiterCount: delimiters.length, active: true });
      index += 1;
    } else if (char === "]") {
      const opener = brackets.pop();
      const tail = opener?.active === true ? linkTail(line, index + 1, to) : undefined;
      if (opener === undefined || tail === undefined || index === opener.from + 1) {
        index += 1;
        continue;
      }
      const link: ExternalLink = {
        kind: "external",
        from: opener.from,
        to: tail.end,
        text: { from: opener.from + 1, to: index },
        destination: tail.destination,
        url: tail.url,
        urlEnd: tail.urlEnd,
      };
      // Links do not contain links: drop bare URLs in its text, and no
      // earlier [ may open another.
      while ((links.at(-1)?.from ?? -1) > link.from) links.pop();
      links.push(link);
      ranges.push({ from: link.from, to: link.to, style: "link" });
      for (const earlier of brackets) earlier.active = false;
      // Emphasis inside the link text pairs only within it.
      matchEmphasis(delimiters.splice(opener.delimiterCount), ranges, marks);
      index = tail.end;
    } else {
      const end = char === "h" ? bareUrlEnd(line, index, to) : undefined;
      if (end === undefined) {
        index += 1;
      } else {
        const range = { from: index, to: end };
        links.push({
          kind: "external",
          ...range,
          text: range,
          destination: range,
          url: line.slice(index, end),
          urlEnd: end,
        });
        ranges.push({ ...range, style: "link" });
        index = end;
      }
    }
  }
  matchEmphasis(delimiters, ranges, marks);
  const overlaps = (a: TextRange) => (b: TextRange) => a.from < b.to && b.from < a.to;
  const taken = [...ranges.filter((range) => range.style === "code"), ...links];
  return {
    ranges,
    marks,
    links,
    embeds,
    fileEmbeds: fileEmbeds.filter((embed) => !taken.some(overlaps(embed))),
  };
};
