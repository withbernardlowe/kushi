/**
 * Helpers for the editor's browser tests. Test-only: nothing in the editor
 * imports this module.
 */
import { expect, onTestFinished } from "vitest";
import { cdp, commands, server } from "vitest/browser";
import { vaultFilesOf } from "@kushi/core/core/links/index.ts";
import { treeOf } from "@kushi/core/core/links/testing.ts";
import {
  FileNotFound,
  type NotePath,
  type ReadBytesError,
  VaultAccessFailed,
} from "@kushi/core/core/vault/index.ts";
import { type AsyncResult, err, ok, panic } from "@kushi/core/lib/result/index.ts";
import { caret } from "@kushi/core/editor/core/index.ts";
import { lineElementsOf } from "./dom-position.ts";
import { type EditorOptions, type EditorView, mountEditor } from "./editor.ts";
import type { LinkFiles } from "./link-suggestions.ts";
import { checkConsistency, formatMismatches } from "./snapshot.ts";

/**
 * The design tokens the editor's layout and colours depend on. The app
 * supplies them from tokens.css; the view cannot import app styles, so tests
 * set them on the host. Values follow src/app/styles/tokens.css.
 */
const TOKENS: Readonly<Record<string, string>> = {
  "--note-body": "350 16px/round(1.7em, 1px) sans-serif",
  "--note-h1": "700 25.6px/round(1.3em, 1px) sans-serif",
  "--note-h2": "700 20.8px/round(1.3em, 1px) sans-serif",
  "--note-level": "400 11px/15px sans-serif",
  "--paragraph-gap": "1em",
  "--h1-gap-above": "28px",
  "--h2-gap-above": "20px",
  "--h3-gap-above": "12px",
  "--heading-gap-below": "4px",
  "--level-gap": "0.6em",
  "--indent": "1.5em",
  "--marker-gap": "0.5em",
  "--task-box": "0.8em",
  "--task-check-stroke": "1.5px",
  "--bullet-size": "round(0.3em, 1px)",
  "--radius-xs": "2px",
  "--radius-sm": "3px",
  "--space-1": "4px",
  "--space-2": "8px",
  "--space-3": "12px",
  "--ink": "#363431",
  "--ink-muted": "#757370",
  "--ink-meta": "#92908d",
  "--ink-faint": "#aaa8a5",
  "--ink-quote": "#565451",
  "--accent": "#44638a",
  "--link": "var(--accent)",
  "--paper-raised": "#f4f3f1",
  "--shadow-popover": "0 6px 18px rgba(43, 42, 39, 0.14)",
  "--radius-md": "6px",
  "--figure-failed-height": "3em",
  "--radius-item": "5px",
  "--ui-body": "400 13px/20px sans-serif",
  "--ui-url": "400 12px/1.5 monospace",
  "--duration-hover-delay": "500ms",
  "--line-strong": "#c5c3bf",
  "--highlight": "rgba(68, 99, 138, 0.16)",
  "--label": "#dbd9d5",
  "--label-raised": "#dbd9d5",
  "--code-bg": "#e4e2de",
  "--image-bg": "#dbd9d5",
  "--note-code": "400 14px/round(1.7em, 1px) monospace",
  "--duration-reveal": "120ms",
  "--selection": "rgba(68, 99, 138, 0.22)",
  "--font-sans": "sans-serif",
  "--font-mono": "monospace",
};

/**
 * What a file of the test vault reads as: its bytes, or a failure;
 * `gone` is listed but no longer there when read.
 */
export type FakeFile = Uint8Array<ArrayBuffer> | "unreadable" | "gone";

/**
 * A vault of `files` as the editor sees it for its embeds: listed for the
 * link resolver, and read through `readImage`, which counts its reads.
 */
export const fakeVault = (files: Readonly<Record<string, FakeFile>>) => {
  let current = vaultFilesOf(treeOf(Object.keys(files)));
  const contents = new Map(Object.entries(files));
  const listeners = new Set<() => void>();
  const reads: string[] = [];
  const linkFiles: LinkFiles = {
    current: () => current,
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const readImage = async (
    path: NotePath,
  ): AsyncResult<Uint8Array<ArrayBuffer>, ReadBytesError> => {
    reads.push(path);
    const content = contents.get(path);
    if (content === undefined || content === "gone") return err(new FileNotFound(path));
    if (content === "unreadable") return err(new VaultAccessFailed("unreadable"));
    return ok(content);
  };
  return {
    linkFiles,
    readImage,
    reads,
    /** Adds a file, as if written outside Kushi, and lists the vault again. */
    add: (path: string, content: FakeFile) => {
      contents.set(path, content);
      current = vaultFilesOf(treeOf([...contents.keys()]));
      for (const listener of listeners) listener();
    },
  };
};

export type FakeVault = ReturnType<typeof fakeVault>;

const mounted: EditorView[] = [];

/** Mounts a focused editor for `text` in a host that carries the design tokens. */
export const mountForTest = (text: string, options: EditorOptions = {}): EditorView => {
  const host = document.createElement("div");
  for (const [name, value] of Object.entries(TOKENS)) host.style.setProperty(name, value);
  document.body.append(host);
  const view = mountEditor(host, text, options);
  mounted.push(view);
  view.focus();
  return view;
};

/**
 * Destroys every editor `mountForTest` made. Call it from `afterEach`.
 * First waits until each one has handled the input given so far (see
 * `settled`), except one a test left composing, whose composition will
 * never end (the check leaves its composing lines to the browser), then checks that its screen agrees with its model (see
 * `checkConsistency`), and fails the test with the mismatches if not, once
 * every editor is gone. So a test that breaks lines it never asserts on
 * still fails. Measuring tests call no check while they measure: this one
 * runs after.
 */
export const unmountAll = async (): Promise<void> => {
  await Promise.all(mounted.filter((view) => !view.composing()).map((view) => view.settled()));
  const mismatches = mounted.flatMap((view) => checkConsistency(view));
  for (const view of mounted.splice(0)) view.destroy();
  document.body.replaceChildren();
  if (mismatches.length > 0) panic(formatMismatches(mismatches));
};

/** The elements that draw each line, in order. */
export const lineElements = (view: EditorView): HTMLElement[] => lineElementsOf(view.element);

export const lineAt = (view: EditorView, index: number): HTMLElement =>
  lineElements(view)[index] ?? panic(`no line ${index}`);

/** Puts the caret at `line`, `column` and waits until the editor has handled the move (see `settled`). */
export const placeCaret = async (view: EditorView, line: number, column: number) => {
  view.select(caret(line, column));
  await view.settled();
  expect(view.state().selection).toEqual(caret(line, column));
};

/**
 * Each of `steps` (or `0` up to `steps`, given a count), stopping the test
 * with the reason `signal` was aborted for, before each step, once it is.
 * Pass the test context's `signal`, which Vitest aborts when the test times
 * out: a loop that sends dozens of inputs or more then stops at its timeout,
 * instead of going on typing into the tests after it.
 *
 * ```ts
 * test("…", async ({ signal }) => {
 *   for (const _ of whileRunning(signal, 600)) await userEvent.keyboard("{ArrowRight}");
 * });
 * ```
 */
export function whileRunning(signal: AbortSignal, steps: number): Generator<number>;
export function whileRunning<T>(signal: AbortSignal, steps: Iterable<T>): Generator<T>;
export function* whileRunning<T>(
  signal: AbortSignal,
  steps: number | Iterable<T>,
): Generator<number | T> {
  const all = typeof steps === "number" ? Array.from({ length: steps }, (_, step) => step) : steps;
  for (const step of all) {
    signal.throwIfAborted();
    yield step;
  }
}

/**
 * The timeout for a test that sends a dozen or more key presses or clicks
 * one call at a time because it checks something after each. Alone a call
 * takes a few milliseconds, but with three `pnpm check` at once (load about
 * 40 on 16 cores) one took up to 750ms, so twenty of them ran past Vitest's
 * default 15 seconds (#139). Pass it as the test's timeout and send each
 * call through `whileRunning`.
 */
export const ONE_CALL_AT_A_TIME_TIMEOUT_MS = 60_000;

/** A rectangle rounded to 1/100 px, so sub-pixel noise does not count as movement. */
export type Box = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

/** Where one line is drawn: its element, and each piece of its raw text. */
export type LineLayout = { readonly line: Box; readonly text: readonly Box[] };

const round = (value: number) => Math.round(value * 100) / 100;

const boxOf = (rect: DOMRect): Box => ({
  left: round(rect.left),
  top: round(rect.top),
  width: round(rect.width),
  height: round(rect.height),
});

/** Every visual fragment of the raw text in a line element. */
const textBoxes = (lineElement: Element): Box[] => {
  const boxes: Box[] = [];
  const walker = document.createTreeWalker(lineElement, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) boxes.push(boxOf(rect));
  }
  return boxes;
};

/**
 * Measures where every line, and every piece of text in it, is drawn.
 * Measure, move the caret, measure again: if the two are equal, the layout
 * did not jump. Hidden text (for example a heading's `#` while the level
 * marker shows) still has a box, so revealing it counts only if it moves
 * something.
 *
 * ```ts
 * const before = measureLayout(view.element);
 * await userEvent.keyboard("{ArrowDown}");
 * expect(measureLayout(view.element)).toEqual(before);
 * ```
 */
export const measureLayout = (root: HTMLElement): LineLayout[] =>
  lineElementsOf(root).map((lineElement) => ({
    line: boxOf(lineElement.getBoundingClientRect()),
    text: textBoxes(lineElement),
  }));

/**
 * The font families of a computed style, unquoted. Chromium quotes names with
 * spaces and Firefox does not, so compare these, not the string.
 */
export const fontFamilies = (style: CSSStyleDeclaration): string[] =>
  style.fontFamily.split(",").map((family) => family.trim().replace(/^"(.*)"$/, "$1"));

/**
 * Whether the tests run in Chromium. They run there, and in CI in Firefox
 * too. Some can run only in Chromium, because they drive it over CDP (IME
 * composition, the device pixel ratio, the fonts a node is drawn with) or
 * rely on its timing. Mark those `test.runIf(inChromium)` or
 * `describe.runIf(inChromium)`, never with a check of their own; in other
 * browsers they are reported as skipped.
 */
export const inChromium = server.browser === "chromium";

/**
 * The fonts that actually draw the nodes `query` finds (a selector or text,
 * as DevTools' search takes it), over CDP, so Chromium only (`inChromium`).
 * Ask this rather than unicode-range or document.fonts.check(): a face can
 * claim code points it has no glyph for. CDP names the face, such as
 * "Noto Sans TC Thin" for a variable font's default instance, not the CSS
 * family, so compare prefixes. A font from this machine rather than the
 * bundled web fonts is marked " (system)". Await document.fonts.ready first.
 */
export const drawnFonts = async (query: string): Promise<string[]> => {
  const session = cdp();
  await session.send("DOM.enable");
  await session.send("CSS.enable");
  // Tests run in an iframe; search pierces into it, a querySelector on the
  // top document would not.
  await session.send("DOM.getDocument", { depth: -1, pierce: true });
  const { searchId, resultCount } = await session.send("DOM.performSearch", { query });
  if (resultCount === 0) panic(`nothing on the page matches ${query}`);
  const { nodeIds } = await session.send("DOM.getSearchResults", {
    searchId,
    fromIndex: 0,
    toIndex: resultCount,
  });
  const names = new Set<string>();
  for (const nodeId of nodeIds) {
    const { fonts } = await session.send("CSS.getPlatformFontsForNode", { nodeId });
    for (const { familyName, isCustomFont } of fonts) {
      names.add(isCustomFont ? familyName : `${familyName} (system)`);
    }
  }
  return [...names];
};

/** A modifier key held while a mouse button changes, as Playwright names it. */
export type MouseModifier = "Alt" | "Control" | "Meta" | "Shift";

/** One mouse action; scripts/browser-commands.ts carries it out and declares the same type. */
type MouseAction = {
  readonly type: "down" | "move" | "up" | "click";
  readonly x: number;
  readonly y: number;
  readonly modifiers?: readonly MouseModifier[];
};

declare module "vitest/browser" {
  interface BrowserCommands {
    mouse: (action: MouseAction) => Promise<void>;
    lockClipboard: () => Promise<number>;
    unlockClipboard: (token: number) => Promise<void>;
  }
}

/**
 * The real mouse, driven by Playwright, so the browser sends trusted events
 * in every browser. Points are in the test's own coordinates, the ones
 * `getBoundingClientRect` gives. Each call waits until the browser has the
 * event, not until the editor has handled it; poll for the result.
 *
 * ```ts
 * await mouse.down(from.x, from.y);
 * await mouse.move(to.x, to.y);
 * await mouse.up(to.x, to.y);
 * await mouse.click(x, y, ["Shift"]);
 * ```
 */
export const mouse = {
  /** Moves to the point and presses the left button, holding `modifiers`. */
  down: (x: number, y: number, modifiers: readonly MouseModifier[] = []) =>
    commands.mouse({ type: "down", x, y, modifiers }),
  /** Moves to the point, the button staying as it is. */
  move: (x: number, y: number) => commands.mouse({ type: "move", x, y }),
  /** Moves to the point and releases the left button, holding `modifiers`. */
  up: (x: number, y: number, modifiers: readonly MouseModifier[] = []) =>
    commands.mouse({ type: "up", x, y, modifiers }),
  /** Presses and releases the left button at the point, holding `modifiers`. */
  click: (x: number, y: number, modifiers: readonly MouseModifier[] = []) =>
    commands.mouse({ type: "click", x, y, modifiers }),
};

/**
 * Runs `body` holding the real clipboard, so no other test file writes it in
 * between. The browser has one clipboard and test files run at once; wrap
 * the whole of a test's use of it, from the first copy or cut to the last
 * paste. Tests that only mock `navigator.clipboard` or read an event's own
 * `clipboardData` do not need it. The clipboard is released when `body`
 * settles, or when the test ends if `body` never does (a timed-out test).
 *
 * ```ts
 * await withClipboard(async () => {
 *   await userEvent.copy();
 *   await userEvent.paste();
 * });
 * ```
 */
export const withClipboard = async <T>(body: () => Promise<T>): Promise<T> => {
  const token = await commands.lockClipboard();
  let held = true;
  const release = async () => {
    if (!held) return;
    held = false;
    await commands.unlockClipboard(token);
  };
  onTestFinished(release);
  try {
    return await body();
  } finally {
    await release();
  }
};
