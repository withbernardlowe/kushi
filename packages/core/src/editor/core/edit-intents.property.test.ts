import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  applyEditIntent,
  type EditIntent,
  createState,
  describeLine,
  type EditorState,
  orderedRange,
  type Position,
  serializeNoteText,
} from "./index.ts";

const text = fc
  .array(
    fc.oneof(
      fc.string({ unit: "grapheme", maxLength: 6 }),
      // List marks, so Enter and Tab often land in list items.
      fc.constantFrom("\t", "- ", "* ", "1. ", "10) "),
      // Task boxes, so Enter and toggling land in tasks.
      fc.constantFrom("[ ] ", "[x] ", "- [ ] ", "- [X]"),
      fc.constantFrom("\n", "\r\n", "  ", "👩‍👩‍👧", "é", "中文", "🇹🇼"),
    ),
    { maxLength: 12 },
  )
  .map((pieces) => pieces.join(""));

/** Any position in `text`, at a code unit boundary of some line. */
const positionIn = (raw: string) => {
  const lines = createState(raw).note.lines;
  return fc
    .nat({ max: lines.length - 1 })
    .chain((line) =>
      fc.nat({ max: lines[line]?.text.length ?? 0 }).map((column): Position => ({ line, column })),
    );
};

const stateArbitrary = text.chain((raw) =>
  fc
    .tuple(positionIn(raw), positionIn(raw))
    .map(([anchor, focus]): EditorState => createState(raw, { anchor, focus })),
);

const intent: fc.Arbitrary<EditIntent> = fc.oneof(
  fc.record({ _tag: fc.constant("InsertText" as const), text }),
  fc.record({
    _tag: fc.constant("Paste" as const),
    text: fc.oneof(text, fc.webUrl({ withQueryParameters: true, withFragments: true })),
  }),
  fc.constantFrom<EditIntent>(
    { _tag: "InsertLineBreak" },
    { _tag: "InsertBreakInItem" },
    { _tag: "IndentItem" },
    { _tag: "OutdentItem" },
    { _tag: "DeleteBackward" },
    { _tag: "DeleteForward" },
    { _tag: "DeleteSelection" },
  ),
);

describe("any edit", () => {
  test("changes only the lines it touched; every other line keeps its text and ending", () => {
    fc.assert(
      fc.property(stateArbitrary, intent, (state, cmd) => {
        const { state: next, change } = applyEditIntent(state, cmd);
        const old = state.note.lines;
        const now = next.note.lines;
        expect(now.slice(0, change.from)).toEqual(old.slice(0, change.from));
        expect(now.slice(change.from + change.inserted)).toEqual(
          old.slice(change.from + change.removed),
        );
        // The touched lines are the selected ones, plus one more when lines join.
        const { anchor, focus } = state.selection;
        const selectedLines = Math.abs(anchor.line - focus.line) + 1;
        expect(change.removed).toBeLessThanOrEqual(selectedLines + 1);
      }),
    );
  });

  test("leaves the caret inside the note", () => {
    fc.assert(
      fc.property(stateArbitrary, intent, (state, cmd) => {
        const { state: next } = applyEditIntent(state, cmd);
        const { line, column } = next.selection.focus;
        expect(column).toBeLessThanOrEqual(next.note.lines[line]?.text.length ?? -1);
      }),
    );
  });
});

describe("toggling a task", () => {
  test("changes at most one character, a space or x in a box, on that line only, and keeps the selection", () => {
    fc.assert(
      fc.property(
        stateArbitrary.chain((state) =>
          fc.tuple(fc.constant(state), fc.nat({ max: state.note.lines.length - 1 })),
        ),
        ([state, line]) => {
          const { state: next, change } = applyEditIntent(state, { _tag: "ToggleTask", line });
          expect(next.selection).toEqual(state.selection);
          const before = serializeNoteText(state.note);
          const after = serializeNoteText(next.note);
          expect(after.length).toBe(before.length);
          const differing = Array.from({ length: before.length }, (_, i) => i).filter(
            (i) => before[i] !== after[i],
          );
          expect(differing.length).toBeLessThanOrEqual(1);
          const boxes = differing.map((at) => before.slice(at - 1, at + 2));
          expect(boxes.every((box) => /^\[[ xX]\]$/.test(box))).toBe(true);
          expect(change).toEqual(
            differing.length === 0
              ? { from: state.selection.focus.line, removed: 0, inserted: 0 }
              : { from: line, removed: 1, inserted: 1 },
          );
        },
      ),
    );
  });
});

/** Where `position` falls in the note's raw text, counted in UTF-16 code units. */
const offsetOf = (state: EditorState, position: Position): number =>
  serializeNoteText({ lines: state.note.lines.slice(0, position.line) }).length + position.column;

describe("pasting", () => {
  test("puts the pasted text in place of the selection, its line breaks in the note's own ending", () => {
    fc.assert(
      fc.property(stateArbitrary, text, (state, pasted) => {
        const before = serializeNoteText(state.note);
        const noteEnding = state.note.lines.find((line) => line.ending !== "")?.ending ?? "\n";
        const normalized = pasted.replaceAll(/\r\n|\n/g, noteEnding);
        const { start, end } = orderedRange(state.selection);
        const { state: next } = applyEditIntent(state, { _tag: "InsertText", text: pasted });
        const expected =
          before.slice(0, offsetOf(state, start)) + normalized + before.slice(offsetOf(state, end));
        expect(serializeNoteText(next.note)).toBe(expected);
        expect(offsetOf(next, next.selection.focus)).toBe(
          offsetOf(state, start) + normalized.length,
        );
      }),
    );
  });
});

/** One-line text as a list of graphemes that stay separate when joined. */
const graphemeList = fc
  .array(
    fc.oneof(
      fc.string({ unit: "grapheme", minLength: 1, maxLength: 1 }),
      fc.constantFrom("👩‍👩‍👧", "é", "🇹🇼", "中", "क्ष"),
    ),
    { minLength: 1, maxLength: 10 },
  )
  .filter((list) => {
    const joined = list.join("");
    if (/[\r\n]/.test(joined)) return false;
    const segments = Array.from(
      new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(joined),
      (s) => s.segment,
    );
    return segments.length === list.length && segments.every((s, i) => s === list[i]);
  });

describe("deleting", () => {
  test("Backspace removes exactly the one grapheme before the caret", () => {
    fc.assert(
      fc.property(
        graphemeList.chain((list) => fc.tuple(fc.constant(list), fc.nat({ max: list.length - 1 }))),
        ([list, index]) => {
          const column = list.slice(0, index + 1).join("").length;
          const { state } = applyEditIntent(createState(list.join(""), caretAt(column)), {
            _tag: "DeleteBackward",
          });
          expect(serializeNoteText(state.note)).toBe(list.toSpliced(index, 1).join(""));
          expect(state.selection.focus.column).toBe(list.slice(0, index).join("").length);
        },
      ),
    );
  });

  test("Delete removes exactly the one grapheme after the caret", () => {
    fc.assert(
      fc.property(
        graphemeList.chain((list) => fc.tuple(fc.constant(list), fc.nat({ max: list.length - 1 }))),
        ([list, index]) => {
          const column = list.slice(0, index).join("").length;
          const { state } = applyEditIntent(createState(list.join(""), caretAt(column)), {
            _tag: "DeleteForward",
          });
          expect(serializeNoteText(state.note)).toBe(list.toSpliced(index, 1).join(""));
          expect(state.selection.focus.column).toBe(column);
        },
      ),
    );
  });
});

const caretAt = (column: number) => ({
  anchor: { line: 0, column },
  focus: { line: 0, column },
});

describe("pasting a URL over selected text", () => {
  test("makes a link to exactly that URL, showing exactly that text", () => {
    const words = fc.string({
      unit: fc.constantFrom("a", "Z", "9", "中", "文", " ", "😀"),
      minLength: 1,
    });
    fc.assert(
      fc.property(
        words,
        fc.webUrl({ withQueryParameters: true, withFragments: true }),
        (word, url) => {
          const selection = {
            anchor: { line: 0, column: 1 },
            focus: { line: 0, column: 1 + word.length },
          };
          const { state } = applyEditIntent(createState(`「${word}」`, selection), {
            _tag: "Paste",
            text: url,
          });
          const line = serializeNoteText(state.note);
          const links = describeLine(line).spans.flatMap((span) => (span.link ? [span.link] : []));
          expect(links.length).toBeGreaterThan(0);
          expect(new Set(links)).toHaveLength(1);
          const [link] = links;
          expect(link?.kind === "external" ? link.url : undefined).toBe(url);
          expect(line.slice(link?.text.from, link?.text.to)).toBe(word);
        },
      ),
    );
  });
});
