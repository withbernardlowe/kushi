/**
 * Helpers for the editor's performance tests: measuring the main-thread
 * work one input causes, and the notes and vaults those tests type into.
 * Test-only: nothing in the editor imports this module.
 *
 * What is measured is main-thread work, not "key press to next frame":
 * headless Chromium paints at a fixed 16.6ms vsync, so waiting for the next
 * frame adds 0-16.7ms of idle time that no optimisation can remove, and a
 * userEvent round trip alone takes ~20ms. Instead each sample runs from the
 * event's own timeStamp (when the browser created it) until the editor has
 * handled it and the layout is forced, plus the editor's work on the
 * selectionchange that follows. That is the time the frame has to absorb.
 */
import { cdp } from "vitest/browser";
import { type VaultFiles, vaultFilesOf } from "../../core/links/index.ts";
import { childPath, type VaultEntry } from "../../core/vault/index.ts";
import { panic } from "../../lib/result/index.ts";
import { lineCount, lineText } from "../core/index.ts";
import type { EditorView } from "./editor.ts";

/** Samples taken and thrown away before measuring, so the JIT and caches are warm. */
export const WARM_UP = 5;
/** Samples measured per scenario. */
export const SAMPLES = 30;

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

/** Resolves after the next frame and the tasks queued before it (such as selectionchange). */
export const settle = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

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

/**
 * How long the main thread is busy because of `act`: from the start event's
 * timeStamp until the editor has handled it and layout is done, plus the
 * time the editor spends on the selectionchange events that follow.
 */
export const measure = async (
  view: EditorView,
  trigger: Trigger,
  act: () => Promise<unknown>,
): Promise<number> => {
  let start: number | undefined;
  let handled: number | undefined;
  let selectionWork = 0;
  let selectionStart = 0;

  const onStart = (event: Event) => {
    start ??= event.timeStamp;
  };
  const onHandled = () => {
    if (start === undefined || handled !== undefined) return;
    view.element.getBoundingClientRect();
    handled = performance.now() - start;
  };
  // Window capture runs before the editor's document listener, a document
  // listener added after mounting runs after it.
  const onSelectionStart = () => {
    selectionStart = performance.now();
  };
  const onSelectionEnd = () => {
    if (handled === undefined) return;
    view.element.getBoundingClientRect();
    selectionWork += performance.now() - selectionStart;
  };

  window.addEventListener(trigger.startsOn, onStart, { capture: true });
  window.addEventListener(trigger.handledOn, onHandled);
  window.addEventListener("selectionchange", onSelectionStart, { capture: true });
  document.addEventListener("selectionchange", onSelectionEnd);
  try {
    await act();
    await settle();
  } finally {
    window.removeEventListener(trigger.startsOn, onStart, { capture: true });
    window.removeEventListener(trigger.handledOn, onHandled);
    window.removeEventListener("selectionchange", onSelectionStart, { capture: true });
    document.removeEventListener("selectionchange", onSelectionEnd);
  }
  if (handled === undefined) panic(`the editor never handled ${trigger.handledOn}`);
  return handled + selectionWork;
};

/**
 * Repeats `act` `WARM_UP + SAMPLES` times and returns the work, in ms, of
 * each run after the warm-up. `undo`, when given, runs after each run,
 * unmeasured.
 */
export const workSamples = async (
  view: EditorView,
  trigger: Trigger,
  act: () => Promise<unknown>,
  undo?: () => Promise<unknown>,
): Promise<number[]> => {
  const samples: number[] = [];
  for (let index = 0; index < WARM_UP + SAMPLES; index++) {
    const work = await measure(view, trigger, act);
    if (index >= WARM_UP) samples.push(work);
    await undo?.();
    await settle();
  }
  return samples;
};

/**
 * Repeats `act` after a warm-up and returns the 95th percentile, in ms, of
 * the work it caused. `undo`, when given, runs after each sample, unmeasured.
 */
export const workPerInput = async (
  view: EditorView,
  trigger: Trigger,
  act: () => Promise<unknown>,
  undo?: () => Promise<unknown>,
): Promise<number> => p95(await workSamples(view, trigger, act, undo));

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

/** A body line near the middle of the note, with the caret in the middle of it. */
export const middleOf = (view: EditorView): { line: number; column: number } => {
  const { note } = view.state();
  let line = Math.floor(lineCount(note) / 2);
  while (lineText(note, line).length < 20) line++;
  return { line, column: Math.floor(lineText(note, line).length / 2) };
};

/** Shows `text` as the composition in progress, the way an IME does for each key. Chromium only. */
export const compose = async (text: string): Promise<void> => {
  await cdp().send("Input.imeSetComposition", {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });
};

/** Ends the composition with `text`, as picking a candidate does. Chromium only. */
export const commit = async (text: string): Promise<void> => {
  await cdp().send("Input.insertText", { text });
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
