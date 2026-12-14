import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { type VaultFiles, vaultFilesOf } from "../../core/links/index.ts";
import { childPath } from "../../core/vault/index.ts";
import { panic } from "../../lib/result/index.ts";
import { lineCount, lineText } from "../core/index.ts";
import type { EditorView } from "./editor.ts";
import {
  COMPOSITION_END,
  commit,
  compose,
  KEY,
  LONG_NOTE,
  middleOf,
  PASTE,
  SAMPLES,
  vaultOf,
  WARM_UP,
  workPerInput,
} from "./performance-testing.ts";
import { fakeVault, inChromium, mountForTest, placeCaret, unmountAll } from "./testing.ts";

// The performance budget: in a 10,000-character note, the work one key press
// causes fits in a frame (16ms). See issue #28. How the work is measured is
// explained in performance-testing.ts.

const BUDGET_MS = 16;

afterEach(unmountAll);

const mountLongNote = (): EditorView => {
  const view = mountForTest(LONG_NOTE);
  expect(view.text().length).toBeGreaterThanOrEqual(10_000);
  return view;
};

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
    const work = await workPerInput(view, COMPOSITION_END, async () => {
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
    const before = view.text().length;
    const work = await workPerInput(view, PASTE, () => userEvent.paste());
    expect(work).toBeLessThan(BUDGET_MS);
    // Every paste inserted the passage, so the work measured was real.
    expect(view.text().length - before).toBe((WARM_UP + SAMPLES) * passageLength);
  });
});

// The link suggestions' budget (#75): with 10,000 or 100,000 files listed,
// a key typed after `[[` fits in a frame, the list's update included. The
// note is a short one, so what grows with the vault is what is measured;
// typing in a long note has its own budget above.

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
