/**
 * The pure half of the editor's performance-test helpers: statistics over
 * samples, and the notes and vaults the tests type into. Test-only: nothing
 * in the editor imports this module. The tests import it through
 * `editor/view/performance-testing.ts`, which adds the measuring.
 */
import { type VaultFiles, vaultFilesOf } from "../../core/links/index.ts";
import { childPath, type VaultEntry } from "../../core/vault/index.ts";
import { panic } from "../../lib/result/index.ts";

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

/** The middle sample; of an even count, the lower of the two middle ones. */
export const median = (samples: readonly number[]): number => percentile(samples, 0.5);

/** Samples taken and thrown away before measuring, so the JIT and caches are warm. */
export const WARM_UP = 5;
/** Samples measured per scenario. */
export const SAMPLES = 30;

/**
 * Samples the long and the short note in turn, `WARM_UP` rounds and then
 * `SAMPLES` rounds that are kept, the note that goes first swapping each
 * round, so a machine that slows down or speeds up meanwhile weighs on both
 * alike. `measured` runs the kept rounds (to trace them, say).
 */
export const interleavedSamples = async (
  long: () => Promise<number>,
  short: () => Promise<number>,
  measured: <T>(rounds: () => Promise<T>) => Promise<T> = (rounds) => rounds(),
): Promise<{ long: number[]; short: number[] }> => {
  const samples: { long: number[]; short: number[] } = { long: [], short: [] };
  const round = async (index: number) => {
    if (index % 2 === 0) {
      samples.long.push(await long());
      samples.short.push(await short());
    } else {
      samples.short.push(await short());
      samples.long.push(await long());
    }
  };
  for (let index = 0; index < WARM_UP; index++) await round(index);
  samples.long.length = 0;
  samples.short.length = 0;
  await measured(async () => {
    for (let index = WARM_UP; index < WARM_UP + SAMPLES; index++) await round(index);
  });
  return samples;
};

/**
 * Undefined when the long note's median is under the short note's times 2
 * plus 0.5ms: the work one input causes does not grow with the note. The
 * 0.5ms keeps a short note's tenths of a millisecond, near the timer's
 * resolution, from failing it. Otherwise both medians, their ratio and
 * the limit.
 */
export const ratioMismatch = (
  long: readonly number[],
  short: readonly number[],
): string | undefined => {
  const longMedian = median(long);
  const shortMedian = median(short);
  const limit = shortMedian * 2 + 0.5;
  if (longMedian < limit) return undefined;
  const ms = (value: number) => `${value.toFixed(2)}ms`;
  return `the long note's median is ${ms(longMedian)}, the short note's ${ms(shortMedian)} (${(longMedian / shortMedian).toFixed(2)} times); it must be under ${ms(shortMedian)} × 2 + 0.5ms = ${ms(limit)}`;
};

/**
 * One section of the fixture notes: a heading, paragraphs with every inline
 * style and links, a divider, a table, a list, task lines and a code block.
 */
export const section = (index: number): string =>
  [
    `## 第 ${index} 節：整理筆記的想法`,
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
 * `section(1)`, `section(2)`, … until it is long enough. Notes of different
 * lengths share their opening, so they differ only in how long they are.
 */
export const noteOf = (minLength: number): string => {
  let text = "---\ntitle: 一萬字的筆記\ntags:\n  - 效能\n---\n# 一萬字的筆記\n\n";
  for (let index = 1; text.length < minLength; index++) text += section(index);
  return text;
};

/**
 * A note of at least 10,000 characters with frontmatter, headings, bold,
 * italic, inline code, highlight, strikethrough, external and internal
 * links, dividers, tables, lists, task lines, quotes and code blocks.
 */
export const LONG_NOTE = noteOf(10_000);

/**
 * The long note's opening and its first two sections, about a tenth of its
 * length. Typing in it and in `LONG_NOTE` at the same place in a section
 * must cost the same.
 */
export const SHORT_NOTE = noteOf(noteOf(0).length + section(1).length + 1);

/** The line of `section(index)`'s heading in `text`, a note `noteOf` made. */
export const sectionStart = (text: string, index: number): number => {
  const line = text.split("\n").indexOf(section(index).split("\n")[0] ?? "");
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

/** A vault of `count` files spread over a few folders, notes and pictures, Chinese and English. */
export const vaultOf = (count: number): VaultFiles =>
  vaultFilesOf(
    Array.from({ length: count }, (_, index): VaultEntry => {
      const folder = FOLDERS[index % FOLDERS.length] ?? "";
      const name =
        folder === "附件"
          ? `IMG_${index}.jpeg`
          : `${TOPICS[index % TOPICS.length] ?? ""} ${2000 + (index % 27)}-${index}.md`;
      return { kind: "file", name, path: childPath(undefined, `${folder}/${name}`) };
    }),
  );
