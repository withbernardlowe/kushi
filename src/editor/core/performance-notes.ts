/**
 * The notes the editor's performance tests type into, what they paste, and
 * how many samples they take of which event. No imports, so the Node
 * scripts can load this module as it is: `pnpm perf:compare`
 * (scripts/perf/compare.ts) uses the same. Test-only.
 */

/** Samples taken and thrown away before measuring, so the JIT and caches are warm. */
export const WARM_UP = 5;
/** Samples measured per scenario. */
export const SAMPLES = 30;

/** Which events a sample runs between. */
export type Trigger = {
  /** The event that starts the work; its timeStamp is the start of the sample. */
  readonly startsOn: "keydown" | "compositionend" | "paste";
  /** The event the editor does the work in; the sample ends once it has bubbled. */
  readonly handledOn: "beforeinput" | "compositionend" | "paste";
};

/** A key press: from keydown until the editor has handled its beforeinput. */
export const KEY: Trigger = { startsOn: "keydown", handledOn: "beforeinput" };
/** The end of a composition, handled in the compositionend itself. */
export const COMPOSITION_END: Trigger = { startsOn: "compositionend", handledOn: "compositionend" };
/** A paste, handled in the paste event itself. */
export const PASTE: Trigger = { startsOn: "paste", handledOn: "paste" };

const HEADING_START = "## 第 ";

/** The heading that starts section `index` of a fixture note. */
export const heading = (index: number): string => `${HEADING_START}${index} 節：整理筆記的想法`;

/** The short or the long note of a pair that share their opening. */
export type NoteLength = "short" | "long";

/**
 * The section a test types in, in `text`, a note `noteOf` made: the short
 * note's last and the long note's middle one, so both have text before it
 * and the long note text after it too.
 */
export const caretSection = (text: string, note: NoteLength): number => {
  const sections = text.split("\n").filter((line) => line.startsWith(HEADING_START)).length;
  return note === "short" ? sections : Math.ceil(sections / 2);
};

/**
 * One section of the fixture notes: a heading, paragraphs with every inline
 * style and links, a divider, a table, a list, task lines and a code block.
 */
export const section = (index: number): string =>
  [
    heading(index),
    "",
    `今天把**筆記系統**的想法重新整理一遍，把 *草稿* 和定稿分開放，指令像 \`pnpm check\` 用行內程式碼標出來。這段文字混合中文與 English words，夠長，會在畫面上折成好幾行。`,
    "",
    `第二段也有 ***粗斜體***、*斜體*、**粗體** 和 \`code\`，還有 [連結](https://example.com/notes "標題")、https://example.com/raw、[[筆記]] 和 [[筆記#標題|別名]]。寫字的時候不該等畫面，畫面要跟上手指。`,
    "",
    "第三段有==螢光標記==、~~刪除線~~，和 **==粗體裡的螢光==**。",
    "",
    "---",
    "",
    "| 項目 | 狀態 |",
    "|---|---|",
    "| 草稿 | ~~未完成~~ |",
    "",
    "- 第一項，有 **粗體**",
    "  - 第二層的項目",
    "    第二層的延續",
    `${index}. 有序清單的項目`,
    "- [ ] 還沒做的任務，有 *斜體*",
    "  - [x] 做完的任務",
    "",
    "> 引用裡有 **粗體** 和 [連結](https://example.com)",
    "> > 第二層的引用",
    "> - 引用裡的清單",
    "",
    "```ts",
    `const section = ${index}; // **not bold** in a code block`,
    "```",
    "",
  ].join("\n");

/**
 * A note of at least `minLength` characters: frontmatter and a title, then
 * `sectionOf(1)`, `sectionOf(2)`, … until it is long enough. Notes of
 * different lengths share their opening, so they differ only in how long
 * they are.
 */
export const noteOf = (
  minLength: number,
  sectionOf: (index: number) => string = section,
): string => {
  let text = "---\ntitle: 一萬字的筆記\ntags:\n  - 效能\n---\n# 一萬字的筆記\n\n";
  for (let index = 1; text.length < minLength; index++) text += sectionOf(index);
  return text;
};

/**
 * A note of at least 10,000 characters with frontmatter, headings, bold,
 * italic, inline code, highlight, strikethrough, external and internal
 * links, dividers, tables, lists, task lines, quotes and code blocks.
 */
export const LONG_NOTE = noteOf(10_000);

/** The first section's heading, a blank line, and the start of its first paragraph: a passage to paste. */
export const PASSAGE = ((lines: string[]) =>
  `${lines[0] ?? ""}\n\n${(lines[2] ?? "").slice(0, 30)}`)(section(1).split("\n"));
