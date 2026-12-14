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
import { panic } from "../../lib/result/index.ts";
import { lineCount, lineText } from "../core/index.ts";
import { p95 } from "../core/performance-testing.ts";
import type { EditorView } from "./editor.ts";

// The pure half (statistics, notes, vaults) runs in Node and is tested
// there; tests import everything from this module.
export {
  LONG_NOTE,
  noteOf,
  p95,
  percentile,
  section,
  vaultOf,
} from "../core/performance-testing.ts";

/** Samples taken and thrown away before measuring, so the JIT and caches are warm. */
export const WARM_UP = 5;
/** Samples measured per scenario. */
export const SAMPLES = 30;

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
