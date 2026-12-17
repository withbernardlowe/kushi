/**
 * The pure half of the editor's performance-test helpers: statistics over
 * samples, and the notes and vaults the tests type into. Test-only: besides
 * the tests, only the measurement page (apps/web/src/app/measurement/) imports it.
 * The tests import it through `editor/view/performance-testing.ts`, which
 * adds the measuring.
 */
import { type VaultFiles, vaultFilesOf } from "../../core/links/index.ts";
import { childPath, type VaultEntry } from "../../core/vault/index.ts";
import { panic } from "../../lib/result/index.ts";

// The notes have no imports of their own, so `pnpm perf:compare` (a plain
// Node script) can load them too.
import { heading, noteOf, section } from "./performance-notes.ts";

export {
  caretSection,
  COMPOSITION_END,
  heading,
  KEY,
  LONG_NOTE,
  type NoteLength,
  noteOf,
  PASSAGE,
  PASTE,
  SAMPLES,
  section,
  type Trigger,
  WARM_UP,
} from "./performance-notes.ts";

/**
 * The nearest-rank percentile: the smallest sample that at least `fraction`
 * of `samples` are at or below. NaN when there are no samples.
 */
export const percentile = (samples: readonly number[], fraction: number): number => {
  const sorted = samples.toSorted((a, b) => a - b);
  return sorted[Math.max(Math.ceil(sorted.length * fraction), 1) - 1] ?? Number.NaN;
};

/** The value below which 95% of `samples` fall. */
export const p95 = (samples: readonly number[]): number => percentile(samples, 0.95);

/**
 * The long note's opening and its first two sections, about a tenth of its
 * length. Typing in it and in `LONG_NOTE` at the same place in a section
 * must cost the same.
 */
export const SHORT_NOTE = noteOf(noteOf(0).length + section(1).length + 1);

/** Where a worst case puts the caret: a line counted from its section's heading, and a column. */
export type SectionCaret = { readonly inSection: number; readonly column: number };

/**
 * A worst case: a short and a long note made of the same section, and where
 * in that section to type. The short note has two sections and the long one
 * at least five and 10,000 characters, so the caret's section (the short
 * note's last, the long note's middle) has text before and after it.
 */
export type WorstCase = {
  readonly short: string;
  readonly long: string;
  readonly caret: SectionCaret;
};

const worstCase = (structure: readonly string[], caret: SectionCaret): WorstCase => {
  const sectionOf = (index: number): string =>
    [heading(index), "", ...structure, "", "後面還有一段普通的文字。", ""].join("\n");
  const opening = noteOf(0).length;
  return {
    short: noteOf(opening + sectionOf(1).length + 1, sectionOf),
    long: noteOf(Math.max(10_000, opening + 4 * sectionOf(1).length + 1), sectionOf),
    // The structure starts on the section's third line.
    caret: { inSection: caret.inSection + 2, column: caret.column },
  };
};

const SENTENCE = "寫字的時候不該等畫面，畫面要跟上手指，English words 也一樣。";
const DENSE_UNIT = "寫字[[筆記]]寫字**粗體**";

/** A list five levels deep and a quote three levels deep; `quoteCaret` is in the quote's third level. */
const NESTING: WorstCase & { readonly quoteCaret: SectionCaret } = {
  ...worstCase(
    [
      "- 第一層",
      "  - 第二層",
      "    - 第三層",
      "      - 第四層",
      "        - 第五層的項目，有 **粗體** 和 [[筆記]]",
      "",
      "> 第一層的引用",
      "> > 第二層的引用",
      "> > > 第三層的引用，有 **粗體** 和 [[筆記]]",
    ],
    { inSection: 4, column: 12 },
  ),
  // The quote's third level is the structure's ninth line, after the heading and a blank line.
  quoteCaret: { inSection: 2 + 8, column: 8 },
};

/**
 * The notes where one line or one block is as large as it gets (#90). The
 * carets given to `worstCase` count from the first line of the structure;
 * the ones it returns, from the section's heading.
 */
export const WORST_CASES = {
  /** One paragraph of several thousand characters, the caret in its middle. */
  longLine: worstCase([SENTENCE.repeat(Math.ceil(3_000 / SENTENCE.length))], {
    inSection: 0,
    column: 1_500,
  }),
  /** A list five levels deep and a quote three levels deep. The caret is in the fifth level. */
  nesting: NESTING,
  /** A table of a hundred rows, the caret in a cell of the fiftieth. */
  table: worstCase(
    [
      "| 項目 | 內容 |",
      "|---|---|",
      ...Array.from({ length: 100 }, (_, row) => `| 第 ${row + 1} 列 | 一些 **粗體** 文字 |`),
    ],
    { inSection: 2 + 49, column: 12 },
  ),
  /** A paragraph with a link or bold every few characters, the caret between plain ones. */
  denseInline: worstCase([DENSE_UNIT.repeat(30)], {
    inSection: 0,
    column: DENSE_UNIT.length * 15 + 1,
  }),
  /** A code block of a thousand lines, the caret in the middle one. */
  codeBlock: worstCase(
    ["```ts", ...Array.from({ length: 1_000 }, (_, line) => `n += ${(line + 1) % 10};`), "```"],
    { inSection: 500, column: 3 },
  ),
} as const satisfies Record<string, WorstCase>;

/** The line of `section(index)`'s heading in `text`, a note `noteOf` made. */
export const sectionStart = (text: string, index: number): number => {
  const line = text.split("\n").indexOf(heading(index));
  return line === -1 ? panic(`the note has no section ${index}`) : line;
};

/**
 * Undefined when one input made as many DOM changes in the long note as in
 * the short note. Otherwise both counts, then the changes only one side
 * made, each with how many more times it made them, most first.
 */
export const domChangesMismatch = (
  long: readonly string[],
  short: readonly string[],
): string | undefined => {
  if (long.length === short.length) return undefined;
  const surplus = new Map<string, number>();
  for (const change of long) surplus.set(change, (surplus.get(change) ?? 0) + 1);
  for (const change of short) surplus.set(change, (surplus.get(change) ?? 0) - 1);
  const only = (sign: 1 | -1): string[] =>
    [...surplus]
      .filter(([, count]) => count * sign > 0)
      .toSorted(([, a], [, b]) => Math.abs(b) - Math.abs(a))
      .map(([change, count]) => `  ${Math.abs(count)} × ${change}`);
  const inLong = only(1);
  const inShort = only(-1);
  return [
    `the long note made ${long.length} DOM changes, the short note ${short.length}`,
    ...(inLong.length > 0 ? ["only in the long note:", ...inLong] : []),
    ...(inShort.length > 0 ? ["only in the short note:", ...inShort] : []),
  ].join("\n");
};

/** Ascending line numbers as ranges of consecutive lines, such as `["0-3", "5"]`. */
export const lineRanges = (lines: readonly number[]): string[] => {
  const ranges: [number, number][] = [];
  for (const line of lines) {
    const last = ranges.at(-1);
    if (last !== undefined && last[1] === line - 1) last[1] = line;
    else ranges.push([line, line]);
  }
  return ranges.map(([first, last]) => (first === last ? `${first}` : `${first}-${last}`));
};

const TOPICS = [
  "會議記錄",
  "讀書筆記",
  "想法",
  "專案 Kushi",
  "旅行",
  "食譜",
  "Meeting notes",
  "設計",
];
const FOLDERS = ["日記", "專案/kushi", "讀書", "附件", "收件匣/2026"];

/** A vault of the files at `paths`, vault paths such as `日記/今天.md`. */
export const vaultFilesAt = (paths: readonly string[]): VaultFiles =>
  vaultFilesOf(
    paths.map((path): VaultEntry => ({
      kind: "file",
      name: path.slice(path.lastIndexOf("/") + 1),
      path: childPath(undefined, path),
    })),
  );

/** A vault of `count` files spread over a few folders, notes and pictures, Chinese and English. */
export const vaultOf = (count: number): VaultFiles =>
  vaultFilesAt(
    Array.from({ length: count }, (_, index) => {
      const folder = FOLDERS[index % FOLDERS.length] ?? "";
      const name =
        folder === "附件"
          ? `IMG_${index}.jpeg`
          : `${TOPICS[index % TOPICS.length] ?? ""} ${2000 + (index % 27)}-${index}.md`;
      return `${folder}/${name}`;
    }),
  );
