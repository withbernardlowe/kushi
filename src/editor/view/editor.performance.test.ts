import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { type VaultFiles, vaultFilesOf } from "../../core/links/index.ts";
import { lineText } from "../core/index.ts";
import type { EditorOptions, EditorView } from "./editor.ts";
import {
  COMPOSITION_END,
  commit,
  compose,
  KEY,
  LONG_NOTE,
  mountWithImagesFor,
  p95,
  PASTE,
  type Place,
  placeCaretAt,
  ratioMismatch,
  SAMPLES,
  SHORT_NOTE,
  sectionStart,
  type Trigger,
  vaultOf,
  WARM_UP,
  workInBoth,
  workPerInput,
} from "./performance-testing.ts";
import { inChromium, mountForTest, placeCaret, unmountAll } from "./testing.ts";

// Timing gates (#89), next to the DOM-change gate in editor.dom-changes.test.ts.
// No absolute frame budget: what a millisecond buys depends on the machine.
// Instead, on whatever machine runs them:
// - the ratio: the same input in the 10,000-character note and in a short
//   note sharing its opening, sampled in turn, must have a median under
//   short × 2 + 0.5ms. It catches work that grows with the note without
//   touching more DOM, such as parsing the whole note on every key.
// - the limit: every scenario's p95 stays under 50ms, which only a
//   catastrophic regression breaks on any machine.
// How the work is measured is explained in performance-testing.ts, and
// docs/agents/testing.md says which gate catches what.

const LIMIT_MS = 50;

afterEach(unmountAll);

/** The editor's suggestion options shown for `view`. */
const shownSuggestions = (view: EditorView): number =>
  view.element.parentElement?.querySelectorAll(".kushi-link-suggestions:popover-open [role=option]")
    .length ?? 0;

type Scenario = {
  readonly mount: (text: string) => Promise<EditorView>;
  readonly place: Place;
  /** Runs once the caret is in place, before sampling. */
  readonly prepare?: (view: EditorView) => Promise<unknown>;
  readonly trigger: Trigger;
  readonly act: (view: EditorView) => Promise<unknown>;
  /** Runs after each sample, unmeasured. */
  readonly undo?: (view: EditorView) => Promise<unknown>;
};

const mountPlain =
  (options: EditorOptions = {}) =>
  async (text: string): Promise<EditorView> =>
    mountForTest(text, options);

/**
 * Mounts the long and the short note, samples `scenario` in both in turn,
 * and returns why the ratio between them fails (undefined when it holds)
 * and the p95s at or over the limit.
 */
const timeInBothNotes = async (
  scenario: Scenario,
): Promise<{ ratio: string | undefined; overLimit: string[] }> => {
  const mount = async (note: "long" | "short") => {
    const view = await scenario.mount(note === "long" ? LONG_NOTE : SHORT_NOTE);
    await placeCaretAt(view, scenario.place, note);
    await scenario.prepare?.(view);
    return view;
  };
  const notes = { long: await mount("long"), short: await mount("short") };
  const samples = await workInBoth(notes, scenario.trigger, scenario.act, scenario.undo);
  return {
    ratio: ratioMismatch(samples.long, samples.short),
    overLimit: (["long", "short"] as const)
      .map((note) => ({ note, p95: p95(samples[note]) }))
      .filter(({ p95: work }) => work >= LIMIT_MS)
      .map(({ note, p95: work }) => `the ${note} note's p95 is ${work.toFixed(2)}ms`),
  };
};

const LENGTH_FREE = { ratio: undefined, overLimit: [] };

// A line in the middle of the section's second paragraph.
const PARAGRAPH: Place = { inSection: 4, column: 20 };

describe.runIf(inChromium)("one input's work does not grow with the note", () => {
  test("typing at the start", async () => {
    expect(
      await timeInBothNotes({
        mount: mountPlain(),
        place: { at: "start" },
        trigger: KEY,
        act: () => userEvent.keyboard("a"),
      }),
    ).toEqual(LENGTH_FREE);
  });

  test("typing in the middle", async () => {
    expect(
      await timeInBothNotes({
        mount: mountPlain(),
        place: PARAGRAPH,
        trigger: KEY,
        act: () => userEvent.keyboard("a"),
      }),
    ).toEqual(LENGTH_FREE);
  });

  test("typing at the end", async () => {
    expect(
      await timeInBothNotes({
        mount: mountPlain(),
        place: { at: "end" },
        trigger: KEY,
        act: () => userEvent.keyboard("a"),
      }),
    ).toEqual(LENGTH_FREE);
  });

  test("ending a composition", async () => {
    expect(
      await timeInBothNotes({
        mount: mountPlain(),
        place: PARAGRAPH,
        trigger: COMPOSITION_END,
        act: async () => {
          await compose("ㄅ");
          await compose("筆");
          await commit("筆");
        },
      }),
    ).toEqual(LENGTH_FREE);
  });

  test("a line break", async () => {
    expect(
      await timeInBothNotes({
        mount: mountPlain(),
        place: PARAGRAPH,
        trigger: KEY,
        act: () => userEvent.keyboard("{Enter}"),
      }),
    ).toEqual(LENGTH_FREE);
  });

  test("pasting a passage", async () => {
    let passageLength = 0;
    const lengths = new Map<EditorView, number>();
    expect(
      await timeInBothNotes({
        mount: mountPlain(),
        place: PARAGRAPH,
        prepare: async (view) => {
          // Copy the first section's heading, a blank line, and part of a
          // paragraph, then put the caret back.
          const { focus } = view.state().selection;
          const heading = sectionStart(view.text(), 1);
          view.select({
            anchor: { line: heading, column: 0 },
            focus: { line: heading + 2, column: 30 },
          });
          await userEvent.copy();
          passageLength = lineText(view.state().note, heading).length + 2 + 30;
          await placeCaret(view, focus.line, focus.column);
          lengths.set(view, view.text().length);
        },
        trigger: PASTE,
        act: () => userEvent.paste(),
      }),
    ).toEqual(LENGTH_FREE);
    // Every paste inserted the passage, so the work measured was real.
    for (const [view, before] of lengths) {
      expect(view.text().length - before).toBe((WARM_UP + SAMPLES) * passageLength);
    }
  });

  test("a key typed after [[", async () => {
    const files = vaultOf(1_000);
    expect(
      await timeInBothNotes({
        mount: mountPlain({ linkFiles: { current: () => files, onChange: () => () => {} } }),
        place: PARAGRAPH,
        prepare: async (view) => {
          // userEvent writes a literal `[` as `[[`.
          await userEvent.keyboard("[[[[");
          expect(shownSuggestions(view)).toBe(10);
        },
        trigger: KEY,
        act: async (view) => {
          await userEvent.keyboard("m");
          expect(shownSuggestions(view)).toBe(10);
        },
        undo: () => userEvent.keyboard("{Backspace}"),
      }),
    ).toEqual(LENGTH_FREE);
  });

  // A note full of images (#81): typing never reloads them.

  test("typing in a note full of images", async () => {
    expect(
      await timeInBothNotes({
        mount: mountWithImagesFor,
        // The second paragraph, below the heading's image and the first paragraph's.
        place: { inSection: 7, column: 20 },
        trigger: KEY,
        act: () => userEvent.keyboard("a"),
      }),
    ).toEqual(LENGTH_FREE);
  });

  test("typing on a line with an image among its text", async () => {
    expect(
      await timeInBothNotes({
        mount: mountWithImagesFor,
        place: { inSection: 1, column: 2 },
        trigger: KEY,
        act: () => userEvent.keyboard("a"),
      }),
    ).toEqual(LENGTH_FREE);
  });
});

// The link suggestions with 10,000 or 100,000 files listed (#75): only the
// 50ms limit. The first letter after `[[` matches almost every name, so the
// search grows with the vault by design (ADR 0006); past the limit is the
// sign to build the two-letter index. The note is a short one, so what grows
// with the vault is what is measured.

/** Mounts a one-line note with `files` listed, the caret after `[[m`. */
const mountTypingLink = async (files: VaultFiles): Promise<EditorView> => {
  const view = mountForTest("短的筆記，一行字而已。", {
    linkFiles: { current: () => files, onChange: () => () => {} },
  });
  await placeCaret(view, 0, 3);
  // userEvent writes a literal `[` as `[[`.
  await userEvent.keyboard("[[[[m");
  expect(shownSuggestions(view)).toBe(10);
  return view;
};

describe.runIf(inChromium).each([10_000, 100_000])(
  "with %i files, a key typed after [[ stays under the limit",
  (count) => {
    // Made for these tests only and let go after them, so the other tests never pay for its memory.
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
          expect(shownSuggestions(view)).toBe(10);
        },
        () => userEvent.keyboard("{Backspace}"),
      );
      expect(work).toBeLessThan(LIMIT_MS);
    });

    test("narrowing what is typed", async () => {
      const view = await mountTypingLink(files);
      const work = await workPerInput(
        view,
        KEY,
        async () => {
          await userEvent.keyboard("e");
          expect(shownSuggestions(view)).toBe(10);
        },
        // Back to `[[m` before the next sample.
        () => userEvent.keyboard("{Backspace}"),
      );
      expect(work).toBeLessThan(LIMIT_MS);
    });

    test("deleting what is typed", async () => {
      const view = await mountTypingLink(files);
      await userEvent.keyboard("e");
      const work = await workPerInput(
        view,
        KEY,
        async () => {
          await userEvent.keyboard("{Backspace}");
          expect(shownSuggestions(view)).toBe(10);
        },
        () => userEvent.keyboard("e"),
      );
      expect(work).toBeLessThan(LIMIT_MS);
    });

    test("a name nothing matches", async () => {
      const view = await mountTypingLink(files);
      const work = await workPerInput(
        view,
        KEY,
        async () => {
          await userEvent.keyboard("q");
          expect(shownSuggestions(view)).toBe(0);
        },
        () => userEvent.keyboard("{Backspace}"),
      );
      expect(work).toBeLessThan(LIMIT_MS);
    });
  },
);
