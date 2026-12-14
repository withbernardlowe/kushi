import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { type VaultFiles, vaultFilesOf } from "../../core/links/index.ts";
import { panic } from "../../lib/result/index.ts";
import type { EditorOptions, EditorView } from "./editor.ts";
import {
  COMPOSITION_END,
  commit,
  compose,
  KEY,
  LONG_NOTE,
  mountWithImagesFor,
  PASSAGE,
  PASTE,
  pasteText,
  type Place,
  placeCaretAt,
  SAMPLES,
  type Trigger,
  vaultOf,
  WARM_UP,
  workPerInput,
  WORST_CASES,
  type WorstCase,
} from "./performance-testing.ts";
import { inChromium, mountForTest, placeCaret, unmountAll } from "./testing.ts";

// The timing gate (#89): in the 10,000-character note, every scenario's p95
// stays under 50ms. Not a frame budget: what a millisecond buys depends on
// the machine, so the limit only catches a catastrophic regression, on any
// machine. That one input's work does not grow with the note is the
// DOM-change gate's job (editor.dom-changes.test.ts); a timing ratio between
// a long and a short note waits for #108. How the work is measured is
// explained in performance-testing.ts, and docs/agents/testing.md says which
// gate catches what.

const LIMIT_MS = 50;

afterEach(unmountAll);

/** The editor's suggestion options shown for `view`. */
const shownSuggestions = (view: EditorView): number =>
  view.element.parentElement?.querySelectorAll(".kushi-link-suggestions:popover-open [role=option]")
    .length ?? 0;

type Scenario = {
  /** The note typed into; LONG_NOTE when not given. */
  readonly note?: string;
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

/** Mounts the long note, puts the caret at `scenario.place`, and returns the p95 of `scenario.act`'s work. */
const workInLongNote = async (scenario: Scenario): Promise<number> => {
  const view = await scenario.mount(scenario.note ?? LONG_NOTE);
  expect(view.text().length).toBeGreaterThanOrEqual(10_000);
  await placeCaretAt(view, scenario.place, "long");
  await scenario.prepare?.(view);
  const { undo } = scenario;
  return workPerInput(
    view,
    scenario.trigger,
    () => scenario.act(view),
    undo === undefined ? undefined : () => undo(view),
  );
};

// A line in the middle of the section's second paragraph.
const PARAGRAPH: Place = { inSection: 4, column: 20 };

describe.runIf(inChromium)(
  "in a 10,000-character note, one input's work stays under the limit",
  () => {
    test("typing at the start", async () => {
      expect(
        await workInLongNote({
          mount: mountPlain(),
          place: { at: "start" },
          trigger: KEY,
          act: () => userEvent.keyboard("a"),
        }),
      ).toBeLessThan(LIMIT_MS);
    });

    test("typing in the middle", async () => {
      expect(
        await workInLongNote({
          mount: mountPlain(),
          place: PARAGRAPH,
          trigger: KEY,
          act: () => userEvent.keyboard("a"),
        }),
      ).toBeLessThan(LIMIT_MS);
    });

    test("typing at the end", async () => {
      expect(
        await workInLongNote({
          mount: mountPlain(),
          place: { at: "end" },
          trigger: KEY,
          act: () => userEvent.keyboard("a"),
        }),
      ).toBeLessThan(LIMIT_MS);
    });

    test("ending a composition", async () => {
      expect(
        await workInLongNote({
          mount: mountPlain(),
          place: PARAGRAPH,
          trigger: COMPOSITION_END,
          act: async () => {
            await compose("ㄅ");
            await compose("筆");
            await commit("筆");
          },
        }),
      ).toBeLessThan(LIMIT_MS);
    });

    test("a line break", async () => {
      expect(
        await workInLongNote({
          mount: mountPlain(),
          place: PARAGRAPH,
          trigger: KEY,
          act: () => userEvent.keyboard("{Enter}"),
        }),
      ).toBeLessThan(LIMIT_MS);
    });

    test("pasting a passage", async () => {
      let pasteInto: { view: EditorView; before: number } | undefined;
      expect(
        await workInLongNote({
          mount: mountPlain(),
          place: PARAGRAPH,
          prepare: async (view) => {
            pasteInto = { view, before: view.text().length };
          },
          trigger: PASTE,
          act: (view) => pasteText(view, PASSAGE),
        }),
      ).toBeLessThan(LIMIT_MS);
      // Every paste inserted the passage, so the work measured was real.
      const { view, before } = pasteInto ?? panic("the note was never mounted");
      expect(view.text().length - before).toBe((WARM_UP + SAMPLES) * PASSAGE.length);
    });

    test("a key typed after [[", async () => {
      const files = vaultOf(1_000);
      expect(
        await workInLongNote({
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
      ).toBeLessThan(LIMIT_MS);
    });

    // A note full of images (#81): typing never reloads them.

    test("typing in a note full of images", async () => {
      expect(
        await workInLongNote({
          mount: mountWithImagesFor,
          // The second paragraph, below the heading's image and the first paragraph's.
          place: { inSection: 7, column: 20 },
          trigger: KEY,
          act: () => userEvent.keyboard("a"),
        }),
      ).toBeLessThan(LIMIT_MS);
    });

    test("typing on a line with an image among its text", async () => {
      expect(
        await workInLongNote({
          mount: mountWithImagesFor,
          place: { inSection: 1, column: 2 },
          trigger: KEY,
          act: () => userEvent.keyboard("a"),
        }),
      ).toBeLessThan(LIMIT_MS);
    });
  },
);

// The worst cases (#90), in their long notes: one line or one block as large
// as it gets. A timing ratio between the long and the short note waits for #108.

describe.runIf(inChromium)("in the worst cases, one key's work stays under the limit", () => {
  const typing = ({ long, caret }: WorstCase, place: Place = caret): Scenario => ({
    note: long,
    mount: mountPlain(),
    place,
    trigger: KEY,
    act: () => userEvent.keyboard("a"),
  });

  test("in the middle of a line of several thousand characters", async () => {
    expect(await workInLongNote(typing(WORST_CASES.longLine))).toBeLessThan(LIMIT_MS);
  });

  test("in a list five levels deep", async () => {
    expect(await workInLongNote(typing(WORST_CASES.nesting))).toBeLessThan(LIMIT_MS);
  });

  test("in a quote three levels deep", async () => {
    const { nesting } = WORST_CASES;
    expect(await workInLongNote(typing(nesting, nesting.quoteCaret))).toBeLessThan(LIMIT_MS);
  });

  test("in a cell in the middle of a hundred-row table", async () => {
    expect(await workInLongNote(typing(WORST_CASES.table))).toBeLessThan(LIMIT_MS);
  });

  test("in a paragraph with a link or bold every few characters", async () => {
    expect(await workInLongNote(typing(WORST_CASES.denseInline))).toBeLessThan(LIMIT_MS);
  });

  test("in the middle of a thousand-line code block", async () => {
    expect(await workInLongNote(typing(WORST_CASES.codeBlock))).toBeLessThan(LIMIT_MS);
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
