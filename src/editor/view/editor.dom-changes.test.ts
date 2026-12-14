import { afterEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { panic } from "../../lib/result/index.ts";
import type { EditorOptions, EditorView } from "./editor.ts";
import {
  commit,
  compose,
  domChanges,
  domChangesMismatch,
  lineRanges,
  LONG_NOTE,
  mountWithImagesFor,
  type Place,
  placeCaretAt,
  SHORT_NOTE,
  sectionStart,
  vaultOf,
} from "./performance-testing.ts";
import { inChromium, lineElements, mountForTest, placeCaret, unmountAll } from "./testing.ts";

// The work one input causes does not grow with the note (#88). The same input,
// at the same place in the same section, makes exactly as many DOM changes in
// the 10,000-character note as in a short note that shares its opening, and
// leaves every line but the caret's the same element. A count of changes is
// the same on any machine, so there is no limit to tune: only equality.

afterEach(unmountAll);

type Scenario = {
  readonly mount: (text: string) => Promise<EditorView>;
  readonly place: Place;
  /** Runs once the caret is in place, before the changes are counted. */
  readonly prepare?: (view: EditorView) => Promise<unknown>;
  readonly act: () => Promise<unknown>;
  /** How many lines after the caret's `act` may draw anew, besides the caret's own. */
  readonly redraws?: number;
};

const mountPlain =
  (options: EditorOptions = {}) =>
  async (text: string): Promise<EditorView> =>
    mountForTest(text, options);

/** The DOM changes `act` made, and the lines other than the caret's it drew anew. */
const run = async (
  note: "long" | "short",
  scenario: Scenario,
): Promise<{ changes: string[]; redrawn: number[] }> => {
  const view = await scenario.mount(note === "long" ? LONG_NOTE : SHORT_NOTE);
  const { line } = await placeCaretAt(view, scenario.place, note);
  await scenario.prepare?.(view);
  const before = lineElements(view);
  const changes = await domChanges(view, scenario.act);
  // An input that changed nothing would pass without measuring anything.
  if (changes.length === 0) panic("the input changed nothing in the editor");
  const redrawn = before
    .map((element, index) => (element.isConnected ? -1 : index))
    .filter((index) => index !== -1 && (index < line || index > line + (scenario.redraws ?? 0)));
  unmountAll();
  return { changes, redrawn };
};

/**
 * Runs `scenario` in the long and in the short note: how their DOM changes
 * differ (undefined when they do not), and which lines other than the
 * caret's each drew anew.
 */
const inBothNotes = async (
  scenario: Scenario,
): Promise<{ mismatch: string | undefined; redrawnInLong: string[]; redrawnInShort: string[] }> => {
  const long = await run("long", scenario);
  const short = await run("short", scenario);
  return {
    mismatch: domChangesMismatch(long.changes, short.changes),
    redrawnInLong: lineRanges(long.redrawn),
    redrawnInShort: lineRanges(short.redrawn),
  };
};

const LENGTH_FREE = { mismatch: undefined, redrawnInLong: [], redrawnInShort: [] };

// A line in the middle of the section's second paragraph.
const PARAGRAPH: Place = { inSection: 4, column: 20 };

test("the long and the short note share their opening and differ tenfold in length", () => {
  expect(LONG_NOTE.startsWith(SHORT_NOTE)).toBe(true);
  expect(LONG_NOTE.length / SHORT_NOTE.length).toBeGreaterThan(5);
});

describe("one input makes as many DOM changes in a long note as in a short one", () => {
  test("typing at the start", async () => {
    expect(
      await inBothNotes({
        mount: mountPlain(),
        place: { at: "start" },
        // A key before the frontmatter's opening `---` ends the frontmatter,
        // so its other four lines are drawn anew as body text.
        redraws: 4,
        act: () => userEvent.keyboard("a"),
      }),
    ).toEqual(LENGTH_FREE);
  });

  test("typing in the middle", async () => {
    expect(
      await inBothNotes({
        mount: mountPlain(),
        place: PARAGRAPH,
        act: () => userEvent.keyboard("a"),
      }),
    ).toEqual(LENGTH_FREE);
  });

  test("typing at the end", async () => {
    expect(
      await inBothNotes({
        mount: mountPlain(),
        place: { at: "end" },
        act: () => userEvent.keyboard("a"),
      }),
    ).toEqual(LENGTH_FREE);
  });

  test.runIf(inChromium)("ending a composition", async () => {
    expect(
      await inBothNotes({
        mount: mountPlain(),
        place: PARAGRAPH,
        prepare: async () => {
          await compose("ㄅ");
          await compose("筆");
        },
        act: () => commit("筆"),
      }),
    ).toEqual(LENGTH_FREE);
  });

  test("a line break", async () => {
    expect(
      await inBothNotes({
        mount: mountPlain(),
        place: PARAGRAPH,
        act: () => userEvent.keyboard("{Enter}"),
      }),
    ).toEqual(LENGTH_FREE);
  });

  test("pasting a passage", async () => {
    expect(
      await inBothNotes({
        mount: mountPlain(),
        place: PARAGRAPH,
        prepare: async (view) => {
          // Copy the first section's heading, a blank line, and part of a
          // paragraph, then put the caret back.
          const { line, column } = view.state().selection.focus;
          const heading = sectionStart(view.text(), 1);
          view.select({
            anchor: { line: heading, column: 0 },
            focus: { line: heading + 2, column: 30 },
          });
          await userEvent.copy();
          await placeCaret(view, line, column);
        },
        act: () => userEvent.paste(),
      }),
    ).toEqual(LENGTH_FREE);
  });

  test("a key typed after [[", async () => {
    const files = vaultOf(1_000);
    expect(
      await inBothNotes({
        mount: mountPlain({ linkFiles: { current: () => files, onChange: () => () => {} } }),
        place: PARAGRAPH,
        prepare: async () => {
          // userEvent writes a literal `[` as `[[`.
          await userEvent.keyboard("[[[[");
          await expect
            .poll(() => document.querySelectorAll(".kushi-link-suggestions [role=option]").length)
            .toBe(10);
        },
        act: () => userEvent.keyboard("m"),
      }),
    ).toEqual(LENGTH_FREE);
  });

  test("typing in a note full of images", async () => {
    expect(
      await inBothNotes({
        mount: mountWithImagesFor,
        // The second paragraph, below the heading's image and the first paragraph's.
        place: { inSection: 7, column: 20 },
        act: () => userEvent.keyboard("a"),
      }),
    ).toEqual(LENGTH_FREE);
  });

  test("typing on a line with an image among its text", async () => {
    expect(
      await inBothNotes({
        mount: mountWithImagesFor,
        place: { inSection: 1, column: 2 },
        act: () => userEvent.keyboard("a"),
      }),
    ).toEqual(LENGTH_FREE);
  });
});
