/**
 * Helpers for the editor's browser tests. Test-only: nothing in the editor
 * imports this module.
 */
import { expect, onTestFinished } from "vitest";
import { commands, server } from "vitest/browser";
import { vaultFilesOf } from "../../core/links/index.ts";
import { treeOf } from "../../core/links/testing.ts";
import {
  FileNotFound,
  type NotePath,
  type ReadBytesError,
  VaultAccessFailed,
} from "../../core/vault/index.ts";
import { type AsyncResult, err, ok, panic } from "../../lib/result/index.ts";
import { caret } from "../core/index.ts";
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
  "--note-body": "300 17px/1.8 sans-serif",
  "--note-h1": "600 25.5px/1.4 sans-serif",
  "--note-h2": "600 20.4px/1.4 sans-serif",
  "--note-level": "400 11px/15px sans-serif",
  "--paragraph-gap": "0.9em",
  "--level-gap": "0.6em",
  "--indent": "1.5em",
  "--marker-gap": "0.5em",
  "--task-box": "0.8em",
  "--task-check-stroke": "1.5px",
  "--radius-xs": "2px",
  "--radius-sm": "3px",
  "--space-1": "4px",
  "--space-2": "8px",
  "--space-3": "12px",
  "--ink": "#2a2a2a",
  "--ink-muted": "#7d7a75",
  "--ink-meta": "#9a9792",
  "--ink-faint": "#b3b0aa",
  "--ink-quote": "#5c5a56",
  "--accent": "#2f6fb0",
  "--paper-raised": "#ffffff",
  "--shadow-popover": "0 6px 18px rgba(43, 42, 39, 0.14)",
  "--radius-md": "6px",
  "--figure-failed-height": "3em",
  "--radius-item": "5px",
  "--ui-body": "400 13px/20px sans-serif",
  "--ui-url": "400 12px/1.5 monospace",
  "--duration-hover-delay": "500ms",
  "--line-strong": "#c9c6c0",
  "--highlight": "rgba(47, 111, 176, 0.16)",
  "--label": "#e3e1dc",
  "--code-bg": "#ecebe7",
  "--image-bg": "#e3e1dc",
  "--note-code": "400 14px/1.7 monospace",
  "--duration-reveal": "120ms",
  "--selection": "rgba(47, 111, 176, 0.22)",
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

/** The CRC-32 table PNG chunks are checked with. */
const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc >>> 0;
});

const crc32 = (bytes: Uint8Array): number => {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

/** Writes `parts` one after another into one array. */
const joined = (parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const all = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    all.set(part, offset);
    offset += part.length;
  }
  return all;
};

const uint32 = (value: number): Uint8Array => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
};

/** A PNG chunk: its length, type, data, and the CRC of type and data. */
const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const typed = joined([new TextEncoder().encode(type), data]);
  return joined([uint32(data.length), typed, uint32(crc32(typed))]);
};

/** `data` as a zlib stream of stored (uncompressed) deflate blocks. */
const zlibStored = (data: Uint8Array): Uint8Array => {
  const BLOCK = 0xffff;
  const blocks: Uint8Array[] = [new Uint8Array([0x78, 0x01])];
  for (let start = 0; start < data.length || start === 0; start += BLOCK) {
    const block = data.subarray(start, start + BLOCK);
    const last = start + BLOCK >= data.length ? 1 : 0;
    const { length } = block;
    blocks.push(
      new Uint8Array([last, length & 0xff, length >>> 8, ~length & 0xff, (~length >>> 8) & 0xff]),
      block,
    );
  }
  let a = 1;
  let b = 0;
  for (const byte of data) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  blocks.push(uint32(((b << 16) | a) >>> 0));
  return joined(blocks);
};

/**
 * A PNG `width` by `height`, filled with one colour (black when none is
 * given). Made at once rather than with the canvas: under load,
 * OffscreenCanvas's `convertToBlob` was seen never to resolve, and the test
 * waiting on it timed out (#143).
 */
export const solidPng = (
  width: number,
  height: number,
  [red, green, blue]: readonly [number, number, number] = [0, 0, 0],
): Uint8Array<ArrayBuffer> => {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  // Bit depth 8, colour type 2 (RGB); compression, filter and interlace 0.
  header.set([8, 2, 0, 0, 0], 8);
  const row = 1 + width * 3;
  const pixels = new Uint8Array(row * height);
  for (let y = 0; y < height; y++) {
    // Each row starts with filter type 0 (none), already 0.
    for (let x = 0; x < width; x++) pixels.set([red, green, blue], y * row + 1 + x * 3);
  }
  return joined([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlibStored(pixels)),
    chunk("IEND", new Uint8Array()),
  ]);
};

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
