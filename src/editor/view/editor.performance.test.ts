import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { cdp, userEvent } from "vitest/browser";
import { type VaultFiles, vaultFilesOf } from "../../core/links/index.ts";
import { childPath, type VaultEntry } from "../../core/vault/index.ts";
import { panic } from "../../lib/result/index.ts";
import { lineCount, lineText } from "../core/index.ts";
import type { EditorView } from "./editor.ts";
import { fakeVault, inChromium, mountForTest, placeCaret, unmountAll } from "./testing.ts";

// The performance budget: in a 10,000-character note, the work one key press
// causes fits in a frame (16ms). See issue #28.
//
// What is measured is main-thread work, not "key press to next frame":
// headless Chromium paints at a fixed 16.6ms vsync, so waiting for the next
// frame adds 0-16.7ms of idle time that no optimisation can remove, and a
// userEvent round trip alone takes ~20ms. Instead each sample runs from the
// event's own timeStamp (when the browser created it) until the editor has
// handled it and the layout is forced, plus the editor's work on the
// selectionchange that follows. That is the time the frame has to absorb.

const BUDGET_MS = 16;
const WARM_UP = 5;
const SAMPLES = 30;

afterEach(unmountAll);

/**
 * One section of the fixture: a heading, paragraphs with every inline style
 * and links, a divider, a table, a list, task lines and a code block.
 */
const section = (index: number): string =>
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
 * A note of at least 10,000 characters with frontmatter, headings, bold,
 * italic, inline code, highlight, strikethrough, external and internal
 * links, dividers, tables, lists, task lines, quotes and code blocks.
 */
const LONG_NOTE = ((): string => {
  let text = "---\ntitle: 一萬字的筆記\ntags:\n  - 效能\n---\n# 一萬字的筆記\n\n";
  for (let index = 1; text.length < 10_000; index++) text += section(index);
  return text;
})();

/** The value below which 95% of `samples` fall. */
const p95 = (samples: readonly number[]): number => {
  const sorted = samples.toSorted((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? Number.NaN;
};

/** Resolves after the next frame and the tasks queued before it (such as selectionchange). */
const settle = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

type Trigger = {
  /** The event that starts the work; its timeStamp is the start of the sample. */
  readonly startsOn: "keydown" | "compositionend" | "paste";
  /** The event the editor does the work in; the sample ends once it has bubbled. */
  readonly handledOn: "beforeinput" | "compositionend" | "paste";
};

const KEY: Trigger = { startsOn: "keydown", handledOn: "beforeinput" };

/**
 * How long the main thread is busy because of `act`: from the start event's
 * timeStamp until the editor has handled it and layout is done, plus the
 * time the editor spends on the selectionchange events that follow.
 */
const measure = async (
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
 * Repeats `act` after a warm-up and returns the 95th percentile, in ms, of
 * the work it caused. `undo`, when given, runs after each sample, unmeasured.
 */
const workPerInput = async (
  view: EditorView,
  trigger: Trigger,
  act: () => Promise<unknown>,
  undo?: () => Promise<unknown>,
): Promise<number> => {
  const samples: number[] = [];
  for (let index = 0; index < WARM_UP + SAMPLES; index++) {
    const work = await measure(view, trigger, act);
    if (index >= WARM_UP) samples.push(work);
    await undo?.();
    await settle();
  }
  return p95(samples);
};

const mountLongNote = (): EditorView => {
  const view = mountForTest(LONG_NOTE);
  expect(view.text().length).toBeGreaterThanOrEqual(10_000);
  return view;
};

/** A body line near the middle of the note, with the caret in the middle of it. */
const middleOf = (view: EditorView): { line: number; column: number } => {
  const { note } = view.state();
  let line = Math.floor(lineCount(note) / 2);
  while (lineText(note, line).length < 20) line++;
  return { line, column: Math.floor(lineText(note, line).length / 2) };
};

/** Shows `text` as the composition in progress, the way an IME does for each key. */
const compose = (text: string) =>
  cdp().send("Input.imeSetComposition", {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });

/** Ends the composition with `text`, as picking a candidate does. */
const commit = (text: string) => cdp().send("Input.insertText", { text });

describe.runIf(inChromium)("in a 10,000-character note, one input's work fits in a frame", () => {
  test("typing at the start", async () => {
    const view = mountLongNote();
    await placeCaret(view, 0, 0);
    const work = await workPerInput(view, KEY, () => userEvent.keyboard("a"));
    expect(work).toBeLessThan(BUDGET_MS);
  });

  test("typing in the middle", async () => {
    const view = mountLongNote();
    const { line, column } = middleOf(view);
    await placeCaret(view, line, column);
    const work = await workPerInput(view, KEY, () => userEvent.keyboard("a"));
    expect(work).toBeLessThan(BUDGET_MS);
  });

  test("typing at the end", async () => {
    const view = mountLongNote();
    const last = lineCount(view.state().note) - 1;
    await placeCaret(view, last, lineText(view.state().note, last).length);
    const work = await workPerInput(view, KEY, () => userEvent.keyboard("a"));
    expect(work).toBeLessThan(BUDGET_MS);
  });

  test("ending a composition", async () => {
    const view = mountLongNote();
    const { line, column } = middleOf(view);
    await placeCaret(view, line, column);
    const trigger: Trigger = { startsOn: "compositionend", handledOn: "compositionend" };
    const work = await workPerInput(view, trigger, async () => {
      await compose("ㄅ");
      await compose("筆");
      await commit("筆");
    });
    expect(work).toBeLessThan(BUDGET_MS);
  });

  test("a line break", async () => {
    const view = mountLongNote();
    const { line, column } = middleOf(view);
    await placeCaret(view, line, column);
    const work = await workPerInput(view, KEY, () => userEvent.keyboard("{Enter}"));
    expect(work).toBeLessThan(BUDGET_MS);
  });

  test("pasting a passage", async () => {
    const view = mountLongNote();
    // Copy a heading, a blank line, and part of a paragraph to paste back.
    // (Lines 0 to 4 are the frontmatter, then the note's title and a blank line.)
    view.select({ anchor: { line: 7, column: 0 }, focus: { line: 9, column: 30 } });
    await userEvent.copy();
    const passageLength = lineText(view.state().note, 7).length + 2 + 30;
    const { line, column } = middleOf(view);
    await placeCaret(view, line, column);
    const trigger: Trigger = { startsOn: "paste", handledOn: "paste" };
    const before = view.text().length;
    const work = await workPerInput(view, trigger, () => userEvent.paste());
    expect(work).toBeLessThan(BUDGET_MS);
    // Every paste inserted the passage, so the work measured was real.
    expect(view.text().length - before).toBe((WARM_UP + SAMPLES) * passageLength);
  });
});

// The link suggestions' budget (#75): with 10,000 or 100,000 files listed,
// a key typed after `[[` fits in a frame, the list's update included. The
// note is a short one, so what grows with the vault is what is measured;
// typing in a long note has its own budget above.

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
const vaultOf = (count: number): VaultFiles =>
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

const shownSuggestions = (): number =>
  document.querySelectorAll(".kushi-link-suggestions:popover-open [role=option]").length;

/** Mounts a one-line note with `files` listed, the caret after `[[m`. */
const mountTypingLink = async (files: VaultFiles): Promise<EditorView> => {
  const view = mountForTest("短的筆記，一行字而已。", {
    linkFiles: { current: () => files, onChange: () => () => {} },
  });
  await placeCaret(view, 0, 3);
  // userEvent writes a literal `[` as `[[`.
  await userEvent.keyboard("[[[[m");
  expect(shownSuggestions()).toBe(10);
  return view;
};

describe.runIf(inChromium).each([10_000, 100_000])(
  "with %i files, a key typed after [[ fits in a frame",
  (count) => {
    // Made for these tests only and let go after them, so the other budgets never pay for its memory.
    let files: VaultFiles = vaultFilesOf([]);
    beforeAll(() => {
      files = vaultOf(count);
    });
    afterAll(() => {
      files = vaultFilesOf([]);
    });

    test("the first letter after [[, which most names hold", async () => {
      const view = await mountTypingLink(files);
      await userEvent.keyboard("{Backspace}");
      const work = await workPerInput(
        view,
        KEY,
        async () => {
          await userEvent.keyboard("m");
          expect(shownSuggestions()).toBe(10);
        },
        () => userEvent.keyboard("{Backspace}"),
      );
      expect(work).toBeLessThan(BUDGET_MS);
    });

    test("narrowing what is typed", async () => {
      const view = await mountTypingLink(files);
      const work = await workPerInput(
        view,
        KEY,
        async () => {
          await userEvent.keyboard("e");
          expect(shownSuggestions()).toBe(10);
        },
        // Back to `[[m` before the next sample.
        () => userEvent.keyboard("{Backspace}"),
      );
      expect(work).toBeLessThan(BUDGET_MS);
    });

    test("deleting what is typed", async () => {
      const view = await mountTypingLink(files);
      await userEvent.keyboard("e");
      const work = await workPerInput(
        view,
        KEY,
        async () => {
          await userEvent.keyboard("{Backspace}");
          expect(shownSuggestions()).toBe(10);
        },
        () => userEvent.keyboard("e"),
      );
      expect(work).toBeLessThan(BUDGET_MS);
    });

    test("a name nothing matches", async () => {
      const view = await mountTypingLink(files);
      const work = await workPerInput(
        view,
        KEY,
        async () => {
          await userEvent.keyboard("q");
          expect(shownSuggestions()).toBe(0);
        },
        () => userEvent.keyboard("{Backspace}"),
      );
      expect(work).toBeLessThan(BUDGET_MS);
    });
  },
);

// With the list open in a long note, a key typed after `[[` still fits in a
// frame: the list redraws and places itself once per key, not once for the
// edit and again for the selectionchange that follows it.
describe.runIf(inChromium)("in a 10,000-character note with [[ open", () => {
  test("a key typed after [[ fits in a frame", async () => {
    const files = vaultOf(1_000);
    const view = mountForTest(LONG_NOTE, {
      linkFiles: { current: () => files, onChange: () => () => {} },
    });
    const { line, column } = middleOf(view);
    await placeCaret(view, line, column);
    // userEvent writes a literal `[` as `[[`.
    await userEvent.keyboard("[[[[");
    expect(shownSuggestions()).toBe(10);
    const work = await workPerInput(
      view,
      KEY,
      async () => {
        await userEvent.keyboard("m");
        expect(shownSuggestions()).toBe(10);
      },
      () => userEvent.keyboard("{Backspace}"),
    );
    expect(work).toBeLessThan(BUDGET_MS);
  });
});

// A note full of images (#81): typing never reloads them, so a key still fits
// in a frame however many images the note embeds.

/** A PNG `width` by `height`, filled with one colour. */
const png = async (width: number, height: number): Promise<Uint8Array<ArrayBuffer>> => {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d") ?? panic("no 2d context");
  context.fillRect(0, 0, width, height);
  const blob = await canvas.convertToBlob({ type: "image/png" });
  return new Uint8Array(await blob.arrayBuffer());
};

const IMAGES = 20;

/** `LONG_NOTE` with a line of two embeds after every paragraph, and one among text after each heading. */
const NOTE_WITH_IMAGES = LONG_NOTE.split("\n")
  .flatMap((line, index) => {
    const image = `圖${index % IMAGES}.png`;
    if (line.startsWith("今天") || line.startsWith("第二段")) {
      return [line, "", `![[${image}]] ![[圖${(index + 1) % IMAGES}.png]]`];
    }
    if (line.startsWith("## ")) return [line, `看這張 ![[${image}]] 很美`];
    return [line];
  })
  .join("\n");

describe.runIf(inChromium)("in a 10,000-character note with many images", () => {
  const mountWithImages = async (): Promise<EditorView> => {
    const files: Record<string, Uint8Array<ArrayBuffer>> = {};
    for (let index = 0; index < IMAGES; index++) {
      files[`附件/圖${index}.png`] = await png(200 + index * 10, 120);
    }
    const vault = fakeVault(files);
    const view = mountForTest(NOTE_WITH_IMAGES, {
      linkFiles: vault.linkFiles,
      images: {
        files: vault.linkFiles,
        notePath: childPath(undefined, "筆記.md"),
        read: vault.readImage,
      },
    });
    const embeds = NOTE_WITH_IMAGES.split("![[").length - 1;
    expect(embeds).toBeGreaterThanOrEqual(80);
    await expect
      .poll(() => view.element.querySelectorAll(".kushi-figure img").length, { timeout: 5000 })
      .toBe(embeds);
    return view;
  };

  test("typing in the middle", async () => {
    const view = await mountWithImages();
    const { line, column } = middleOf(view);
    await placeCaret(view, line, column);
    const work = await workPerInput(view, KEY, () => userEvent.keyboard("a"));
    expect(work).toBeLessThan(BUDGET_MS);
  });

  test("typing on a line with an image among its text", async () => {
    const view = await mountWithImages();
    const { note } = view.state();
    let line = Math.floor(lineCount(note) / 2);
    while (!lineText(note, line).startsWith("看這張")) line++;
    await placeCaret(view, line, 2);
    const work = await workPerInput(view, KEY, () => userEvent.keyboard("a"));
    expect(work).toBeLessThan(BUDGET_MS);
  });
});
