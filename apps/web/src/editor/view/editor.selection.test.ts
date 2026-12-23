import { afterEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import { caret, type Selection } from "@kushi/core/editor/core/index.ts";
import type { EditorView } from "./index.ts";
import { snapshotOf } from "./snapshot.ts";
import { lineAt, mountForTest, mouse, placeCaret, unmountAll, withClipboard } from "./testing.ts";

// The real clipboard is one for the whole browser, shared with every other
// test file running at once. Each clipboard test runs inside withClipboard,
// a lock held in Node, so no other file writes the clipboard between its
// copy and its paste.

const SELECTION_COLOUR = "rgb(10, 20, 30)";

const mount = (text: string): EditorView => {
  const view = mountForTest(text);
  // The host mountForTest made, which carries the design tokens.
  const host = view.element.parentElement?.parentElement ?? panic("no host");
  host.style.setProperty("--selection", SELECTION_COLOUR);
  return view;
};

afterEach(unmountAll);

const lineTexts = (view: EditorView): string[] => snapshotOf(view).lines.map(({ text }) => text);

const range = (anchor: [number, number], focus: [number, number]): Selection => ({
  anchor: { line: anchor[0], column: anchor[1] },
  focus: { line: focus[0], column: focus[1] },
});

const selectRange = async (view: EditorView, selection: Selection) => {
  view.select(selection);
  await view.settled();
  expect(view.state().selection).toEqual(selection);
};

/**
 * Puts `data` on the real clipboard the way another app or a web page would:
 * a copy from a textarea whose copy handler writes the given types.
 */
const putOnClipboard = async (data: Record<string, string>) => {
  const source = document.createElement("textarea");
  source.value = "source";
  source.addEventListener("copy", (event) => {
    for (const [type, value] of Object.entries(data)) event.clipboardData?.setData(type, value);
    event.preventDefault();
  });
  document.body.append(source);
  source.select();
  await userEvent.copy();
  source.remove();
};

/**
 * What a paste would get as text/plain from the real clipboard: a paste into
 * a textarea, read by its paste handler.
 */
const plainTextOnClipboard = async (): Promise<string> => {
  const target = document.createElement("textarea");
  let text = "";
  target.addEventListener("paste", (event) => {
    text = event.clipboardData?.getData("text/plain") ?? "";
    event.preventDefault();
  });
  document.body.append(target);
  target.focus();
  await userEvent.paste();
  target.remove();
  return text;
};

/** A point for `column` in line `line`, halfway down the line. */
const pointAt = (view: EditorView, line: number, column: number) => {
  const text = lineAt(view, line).firstChild ?? panic("no text");
  const r = document.createRange();
  r.setStart(text, column);
  const rect = r.getBoundingClientRect();
  return { x: rect.left, y: rect.top + rect.height / 2 };
};

/** The red channel of each pixel drawn in `element` at `x`, from its top to its bottom. */
const redColumn = async (element: Element, x: number) => {
  const shot = await page.screenshot({ element, save: false });
  const bytes = Uint8Array.from(atob(shot), (char) => char.charCodeAt(0));
  const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = canvas.getContext("2d") ?? panic("no 2d context");
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, image.width, image.height);
  const column = Math.round(x - element.getBoundingClientRect().left);
  return Array.from(
    { length: image.height },
    (_, row) => data[(row * image.width + column) * 4] ?? 0,
  );
};

describe("selecting", () => {
  test("Shift and the arrow keys select, and the model follows", async () => {
    const view = mount("hello\nworld");
    await placeCaret(view, 0, 3);
    await userEvent.keyboard("{Shift>}{ArrowRight}{ArrowRight}{/Shift}");
    await view.settled();
    expect(view.state().selection).toEqual(range([0, 3], [0, 5]));
    await userEvent.keyboard("{Shift>}{ArrowDown}{End}{/Shift}");
    await view.settled();
    expect(view.state().selection).toEqual(range([0, 3], [1, 5]));
  });

  test("dragging the mouse selects, and the model follows", async () => {
    const view = mount("hello world\nsecond line");
    const from = pointAt(view, 0, 2);
    const to = pointAt(view, 1, 3);
    await mouse.down(from.x, from.y);
    await mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2);
    await mouse.move(to.x, to.y);
    await mouse.up(to.x, to.y);
    await view.settled();
    expect(view.state().selection).toEqual(range([0, 2], [1, 3]));
  });

  test("Ctrl/Cmd+A selects the whole note", async () => {
    const view = mount("# one\n\ntwo **b**\nthree");
    await placeCaret(view, 1, 0);
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
    await view.settled();
    expect(view.state().selection).toEqual(range([0, 0], [3, 5]));
  });

  test("focus given back from a text box keeps the selection where it was", async () => {
    const view = mount("hello\nworld");
    await selectRange(view, range([1, 1], [1, 3]));
    const box = document.createElement("input");
    document.body.append(box);
    box.focus();
    await userEvent.keyboard("abc");
    await view.settled();
    // As a dialog that closes gives the focus back to what had it.
    view.element.focus();
    await view.settled();
    expect(view.state().selection).toEqual(range([1, 1], [1, 3]));
    await userEvent.keyboard("X");
    await view.settled();
    expect(lineTexts(view)).toEqual(["hello", "wXld"]);
  });

  describe("focus coming from a text box into a long note", () => {
    const mountBelowFocusedBox = () => {
      const box = document.createElement("input");
      document.body.append(box);
      const view = mount(Array.from({ length: 80 }, (_, index) => `line ${index}`).join("\n"));
      // Firefox scrolls to what is focused a moment later, over the test's own scrolling.
      box.focus({ preventScroll: true });
      return { view, box };
    };

    test.each([
      ["as it opened", 0, 14],
      ["scrolled", 600, 40],
    ])("a click puts the caret where it lands, the page %s", async (_, scrolled, line) => {
      const { view } = mountBelowFocusedBox();
      scrollTo({ top: scrolled, behavior: "instant" });
      const { x, y } = pointAt(view, line, 3);
      await mouse.click(x, y);
      await view.settled();
      expect(document.activeElement).toBe(view.element);
      expect(view.state().selection).toEqual(caret(line, 3));
      expect(snapshotOf(view).selection).toEqual(caret(line, 3));
      expect(scrollY).toBe(scrolled);
    });

    test("a click with the right button puts it there too", async () => {
      const { view } = mountBelowFocusedBox();
      await userEvent.click(lineAt(view, 14), { button: "right", position: { x: 20, y: 10 } });
      await view.settled();
      expect(document.activeElement).toBe(view.element);
      expect(view.state().selection.focus.line).toBe(14);
      expect(snapshotOf(view).selection).toEqual(view.state().selection);
    });

    test("Tab leaves the caret where it was", async () => {
      const { view, box } = mountBelowFocusedBox();
      await selectRange(view, caret(14, 3));
      box.focus();
      await userEvent.keyboard("{Tab}");
      await view.settled();
      expect(document.activeElement).toBe(view.element);
      expect(view.state().selection).toEqual(caret(14, 3));
      expect(snapshotOf(view).selection).toEqual(caret(14, 3));
    });

    test("Tab into a note not yet clicked puts the caret at its start", async () => {
      const { view } = mountBelowFocusedBox();
      await userEvent.keyboard("{Tab}");
      await view.settled();
      expect(document.activeElement).toBe(view.element);
      expect(view.state().selection).toEqual(caret(0, 0));
      expect(snapshotOf(view).selection).toEqual(caret(0, 0));
    });
  });

  test("the selection is drawn in the selection colour", () => {
    const view = mount("abc");
    expect(getComputedStyle(lineAt(view, 0), "::selection").backgroundColor).toBe(SELECTION_COLOUR);
  });

  test("a selected blank line's highlight stays inside it, so a see-through colour never doubles up", async () => {
    const view = mount(" x\n\n x");
    view.element.style.setProperty("--selection", "rgba(0, 0, 255, 0.5)");
    await selectRange(view, range([0, 0], [2, 2]));
    // The leading spaces have no ink, so this column shows only the highlight.
    const reds = await redColumn(view.element, lineAt(view, 0).getBoundingClientRect().left + 2);
    // The column crosses the highlight somewhere.
    expect(reds.filter((red) => red < 200).length).toBeGreaterThan(0);
    // On white, one layer of the highlight has red 127; two layers, 63.
    expect(reds.filter((red) => red < 100)).toEqual([]);
  });
});

describe("replacing and deleting a selection", () => {
  test("typing replaces the selected text", async () => {
    const view = mount("hello world");
    await selectRange(view, range([0, 6], [0, 11]));
    await userEvent.keyboard("Kushi");
    await view.settled();
    expect(view.text()).toBe("hello Kushi");
    expect(view.state().selection).toEqual(caret(0, 11));
  });

  test("typing replaces a selection that spans lines", async () => {
    const view = mount("one\ntwo\nthree");
    await selectRange(view, range([2, 2], [0, 1]));
    await userEvent.keyboard("X");
    await view.settled();
    expect(view.text()).toBe("oXree");
    expect(lineTexts(view)).toEqual(["oXree"]);
  });

  test("Backspace deletes the whole selection, across lines too", async () => {
    const view = mount("one\n\ntwo\nthree");
    await selectRange(view, range([0, 2], [3, 2]));
    await userEvent.keyboard("{Backspace}");
    await view.settled();
    expect(view.text()).toBe("onree");
    expect(lineTexts(view)).toEqual(["onree"]);
    expect(view.state().selection).toEqual(caret(0, 2));
  });

  test("Delete deletes the whole selection, across lines too", async () => {
    const view = mount("one\ntwo\nthree");
    await selectRange(view, range([1, 3], [0, 1]));
    await userEvent.keyboard("{Delete}");
    await view.settled();
    expect(view.text()).toBe("o\nthree");
    expect(lineTexts(view)).toEqual(["o", "three"]);
  });

  test("Ctrl/Cmd+A then typing replaces the whole note", async () => {
    const view = mount("one\ntwo");
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
    await view.settled();
    expect(view.state().selection).toEqual(range([0, 0], [1, 3]));
    await userEvent.keyboard("z");
    await view.settled();
    expect(view.text()).toBe("z");
    expect(lineTexts(view)).toEqual(["z"]);
  });
});

describe("the clipboard", () => {
  test("copy puts the raw Markdown of the selection on the clipboard, symbols included", () =>
    withClipboard(async () => {
      const view = mount("# Title\n\nsome **bold** and `code`");
      await selectRange(view, range([0, 2], [2, 13]));
      await userEvent.copy();
      await view.settled();
      expect(view.text()).toBe("# Title\n\nsome **bold** and `code`");
      await placeCaret(view, 2, 24);
      await userEvent.paste();
      await view.settled();
      expect(view.text()).toBe("# Title\n\nsome **bold** and `code`Title\n\nsome **bold**");
    }));

  test("copy writes the selection's raw text as text/plain", () =>
    withClipboard(async () => {
      const view = mount("a\r\n**b**");
      await selectRange(view, range([0, 0], [1, 4]));
      await userEvent.copy();
      await view.settled();
      expect(await plainTextOnClipboard()).toBe("a\r\n**b*");
    }));

  test("cut puts the selection on the clipboard and removes it", () =>
    withClipboard(async () => {
      const view = mount("keep *this* here\nnext");
      await selectRange(view, range([0, 5], [1, 2]));
      await userEvent.cut();
      await view.settled();
      expect(view.text()).toBe("keep xt");
      expect(lineTexts(view)).toEqual(["keep xt"]);
      expect(view.state().selection).toEqual(caret(0, 5));
      await placeCaret(view, 0, 7);
      await userEvent.paste();
      await view.settled();
      expect(view.text()).toBe("keep xt*this* here\nne");
    }));

  test("pasting several lines keeps every line break and blank line", () =>
    withClipboard(async () => {
      const view = mount("ab");
      await putOnClipboard({ "text/plain": "one\n\n\ntwo\nthree" });
      await placeCaret(view, 0, 1);
      await userEvent.paste();
      await view.settled();
      expect(view.text()).toBe("aone\n\n\ntwo\nthreeb");
      expect(lineTexts(view)).toEqual(["aone", "", "", "two", "threeb"]);
      expect(view.state().selection).toEqual(caret(4, 5));
    }));

  test("pasting text with CRLF line breaks splits it into lines in the note's own ending", () =>
    withClipboard(async () => {
      const view = mount("ab");
      await putOnClipboard({ "text/plain": "one\r\n\r\ntwo" });
      await placeCaret(view, 0, 1);
      await userEvent.paste();
      await view.settled();
      expect(lineTexts(view)).toEqual(["aone", "", "twob"]);
      expect(view.text()).toBe("aone\n\ntwob");
    }));

  test("pasting formatted content from a web page brings in only its plain text", () =>
    withClipboard(async () => {
      const view = mount("ab");
      await putOnClipboard({
        "text/html": "<p><b>Bold</b> and <a href='https://example.com'>link</a></p>",
        "text/plain": "Bold and link",
      });
      await placeCaret(view, 0, 1);
      await userEvent.paste();
      await view.settled();
      expect(view.text()).toBe("aBold and linkb");
      expect(lineAt(view, 0).querySelector("b, a, p")).toBeNull();
      expect(lineTexts(view)).toEqual(["aBold and linkb"]);
    }));

  test("pasting replaces the selection", () =>
    withClipboard(async () => {
      const view = mount("hello world");
      await putOnClipboard({ "text/plain": "there" });
      await selectRange(view, range([0, 6], [0, 11]));
      await userEvent.paste();
      await view.settled();
      expect(view.text()).toBe("hello there");
    }));
});
