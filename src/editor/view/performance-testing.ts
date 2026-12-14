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
import { expect, inject } from "vitest";
import { cdp, commands } from "vitest/browser";
import { childPath } from "../../core/vault/index.ts";
import { panic } from "../../lib/result/index.ts";
import { p95, SAMPLES, sectionStart, WARM_UP } from "../core/performance-testing.ts";
import { CARET_CLASS } from "./caret.ts";
import type { EditorView } from "./editor.ts";
import { fakeVault, mountForTest } from "./testing.ts";

// The pure half (statistics, notes, vaults) runs in Node and is tested
// there; tests import everything from this module.
export {
  domChangesMismatch,
  lineRanges,
  LONG_NOTE,
  noteOf,
  p95,
  PASSAGE,
  percentile,
  SAMPLES,
  SHORT_NOTE,
  section,
  sectionStart,
  vaultOf,
  WARM_UP,
  WORST_CASES,
  type WorstCase,
} from "../core/performance-testing.ts";

declare module "vitest" {
  interface ProvidedContext {
    /** KUSHI_TRACE is set: record a Chromium trace of each scenario (vite.config.ts). */
    tracing: boolean;
  }
}

declare module "vitest/browser" {
  interface BrowserCommands {
    /** Starts a Chromium trace of the test page (scripts/trace.ts). */
    startTrace: () => Promise<void>;
    /** Stops it, writes it under .vitest/traces/ and prints the file's path. */
    stopTrace: (testName: string) => Promise<void>;
  }
}

const tracing = inject("tracing");

/**
 * Runs `run`, and when KUSHI_TRACE is set records a Chromium trace of it,
 * written to a file named after the current test and printed. Without
 * KUSHI_TRACE it only runs `run`. `workSamples` traces its measured
 * samples with it; a scenario that measures some other way wraps its
 * measuring in it too.
 */
export const traced = async <T>(run: () => Promise<T>): Promise<T> => {
  if (!tracing) return run();
  await commands.startTrace();
  try {
    return await run();
  } finally {
    await commands.stopTrace(expect.getState().currentTestName ?? "unnamed");
  }
};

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
    // In a trace, the Timings track shows what each sample counted.
    if (tracing) performance.measure(`input: ${trigger.startsOn}`, { start, duration: handled });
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
    if (tracing) performance.measure("input: selectionchange", { start: selectionStart });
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
 * unmeasured. With KUSHI_TRACE set, the runs after the warm-up are traced.
 */
export const workSamples = async (
  view: EditorView,
  trigger: Trigger,
  act: () => Promise<unknown>,
  undo?: () => Promise<unknown>,
): Promise<number[]> => {
  const run = async () => {
    const work = await measure(view, trigger, act);
    await undo?.();
    await settle();
    return work;
  };
  for (let index = 0; index < WARM_UP; index++) await run();
  return traced(async () => {
    const samples: number[] = [];
    for (let index = 0; index < SAMPLES; index++) samples.push(await run());
    return samples;
  });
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

/** How many sections `text`, a note `noteOf` made, has. */
const sectionsIn = (text: string): number =>
  text.split("\n").filter((line) => line.startsWith("## 第 ")).length;

/** Where a scenario puts the caret: a line counted from the start of a section, or an end of the note. */
export type Place =
  | { readonly inSection: number; readonly column: number }
  | { readonly at: "start" | "end" };

/**
 * Puts the caret at `place` in `view`, which shows the long or the short
 * note (or either with images). A section's lines go in the long note's
 * middle section and in the short note's last, so both have text after it.
 */
export const placeCaretAt = async (
  view: EditorView,
  place: Place,
  note: "long" | "short",
): Promise<{ line: number; column: number }> => {
  const text = view.text();
  const lines = text.split("\n");
  const caret =
    "inSection" in place
      ? {
          line:
            sectionStart(
              text,
              note === "short" ? sectionsIn(text) : Math.ceil(sectionsIn(text) / 2),
            ) + place.inSection,
          column: place.column,
        }
      : place.at === "start"
        ? { line: 0, column: 0 }
        : { line: lines.length - 1, column: lines.at(-1)?.length ?? 0 };
  view.select({ anchor: caret, focus: caret });
  await expect.poll(() => view.state().selection).toEqual({ anchor: caret, focus: caret });
  return caret;
};

/**
 * Pastes `text` as plain text, the way the browser fires a paste, without
 * the system clipboard: test files running at once share it, so a copy in
 * one could land in another's paste.
 */
export const pasteText = async (view: EditorView, text: string): Promise<void> => {
  const data = new DataTransfer();
  data.setData("text/plain", text);
  const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
  // Firefox drops `clipboardData` given to the constructor of an event a
  // page makes, so it is set on the event itself.
  Object.defineProperty(event, "clipboardData", { value: data });
  view.element.dispatchEvent(event);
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

/** How a node shows in a DOM change: an element's tag and classes, or the node's name. */
const nameOf = (node: Node | null): string =>
  node === null
    ? "nothing"
    : node instanceof Element
      ? [node.localName, ...node.classList].join(".")
      : node.nodeName;

/** One line per node a record added or removed, per text it changed, per attribute it set. */
const changesIn = (record: MutationRecord): string[] => {
  const where = nameOf(record.target);
  if (record.type === "characterData") return [`text in ${nameOf(record.target.parentNode)}`];
  if (record.type === "attributes") return [`@${record.attributeName ?? ""} on ${where}`];
  return [
    ...Array.from(record.addedNodes, (node) => `+ ${nameOf(node)} in ${where}`),
    ...Array.from(record.removedNodes, (node) => `- ${nameOf(node)} in ${where}`),
  ];
};

/** Whether `node` is the drawn caret or inside it. */
const inCaret = (node: Node | null): boolean =>
  (node instanceof Element ? node : (node?.parentElement ?? null))?.closest(`.${CARET_CLASS}`) !==
  null;

/**
 * Gives `view` the focus, and waits until it has it: a test file running at
 * the same time can take it, and keys then go elsewhere.
 */
const focused = async (view: EditorView): Promise<void> => {
  if (document.activeElement !== view.element) view.focus();
  await expect.poll(() => document.activeElement).toBe(view.element);
  await settle();
};

/**
 * The DOM changes `act` makes to the editor, its line elements and what it
 * draws around them (the link suggestions): one entry per node added or
 * removed and per text or attribute changed. Counting nodes, not records,
 * matters: redrawing the whole note can be one record. The drawn caret is
 * left out: it is drawn over the text, not part of it, and it hides and
 * shows as the focus comes and goes. The editor gets the focus first.
 */
export const domChanges = async (
  view: EditorView,
  act: () => Promise<unknown>,
): Promise<string[]> => {
  const root = view.element.parentElement ?? panic("the editor is not mounted");
  await focused(view);
  const records: MutationRecord[] = [];
  const observer = new MutationObserver((batch) => records.push(...batch));
  observer.observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  });
  try {
    await act();
    await settle();
    records.push(...observer.takeRecords());
    return records.filter((record) => !inCaret(record.target)).flatMap(changesIn);
  } finally {
    observer.disconnect();
  }
};

/** A PNG `width` by `height`, filled with one colour. */
const png = async (width: number, height: number): Promise<Uint8Array<ArrayBuffer>> => {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d") ?? panic("no 2d context");
  context.fillRect(0, 0, width, height);
  const blob = await canvas.convertToBlob({ type: "image/png" });
  return new Uint8Array(await blob.arrayBuffer());
};

const IMAGES = 20;

/**
 * `text` with a line of two embeds after every paragraph, and one among text
 * after each heading. The pictures are counted from each heading, so notes
 * that share sections embed the same pictures in them.
 */
export const withImages = (text: string): string => {
  let index = 0;
  return text
    .split("\n")
    .flatMap((line) => {
      if (line.startsWith("## ")) index = 0;
      index++;
      const image = `圖${index % IMAGES}.png`;
      if (line.startsWith("今天") || line.startsWith("第二段")) {
        return [line, "", `![[${image}]] ![[圖${(index + 1) % IMAGES}.png]]`];
      }
      if (line.startsWith("## ")) return [line, `看這張 ![[${image}]] 很美`];
      return [line];
    })
    .join("\n");
};

/** Mounts `withImages(text)` with every picture in the vault, and waits until all are shown. */
export const mountWithImagesFor = async (text: string): Promise<EditorView> => {
  const note = withImages(text);
  const files: Record<string, Uint8Array<ArrayBuffer>> = {};
  for (let index = 0; index < IMAGES; index++) {
    files[`附件/圖${index}.png`] = await png(200 + index * 10, 120);
  }
  const vault = fakeVault(files);
  const view = mountForTest(note, {
    linkFiles: vault.linkFiles,
    images: {
      files: vault.linkFiles,
      notePath: childPath(undefined, "筆記.md"),
      read: vault.readImage,
    },
  });
  const embeds = note.split("![[").length - 1;
  await expect
    .poll(() => view.element.querySelectorAll(".kushi-figure img").length, { timeout: 5000 })
    .toBe(embeds);
  return view;
};
