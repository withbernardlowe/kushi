import { afterEach, describe, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import type { EditorView } from "./index.ts";
import {
  lineAt,
  measureLayout,
  mountForTest as mount,
  placeCaret,
  unmountAll,
  withClipboard,
} from "./testing.ts";
import { snapshotOf } from "./snapshot.ts";

afterEach(async () => {
  vi.restoreAllMocks();
  await unmountAll();
});

const INK_FAINT = "rgb(179, 176, 170)";
const LINE_STRONG = "rgb(201, 198, 192)";
const INK_META = "rgb(154, 151, 146)";
const LINK = "rgb(47, 111, 176)";

const LINE = "前面[文字](https://example.com)後面";

/** What line `line` shows on screen: hidden source is left out. */
const shown = (view: EditorView, line: number): string => lineAt(view, line).innerText;

/** The element drawing the (first) link on `line`. */
const linkAt = (view: EditorView, line: number): HTMLElement =>
  lineAt(view, line).querySelector<HTMLElement>(".kushi-link") ?? panic(`no link on ${line}`);

/** The element drawing the text of the (first) link on `line`. */
const linkTextAt = (view: EditorView, line: number): HTMLElement =>
  linkAt(view, line).querySelector<HTMLElement>(".kushi-link-text") ??
  panic(`no link text on ${line}`);

describe("external links", () => {
  test("a link shows only its text, in the link colour, without an underline", async () => {
    const view = mount(`${LINE}\n下一行`);
    await placeCaret(view, 1, 0);
    expect(snapshotOf(view).lines[0]?.text).toBe(LINE);
    expect(shown(view, 0)).toBe("前面文字後面");
    const style = getComputedStyle(linkTextAt(view, 0));
    expect(style.color).toBe(LINK);
    expect(style.textDecorationLine).toBe("none");
  });

  test("with the caret anywhere from before [ to after ), the whole link shows its source, faint", async () => {
    const view = mount(`${LINE}\n下一行`);
    for (const column of [2, 3, 10, 27]) {
      await placeCaret(view, 0, column);
      expect(shown(view, 0)).toBe(LINE);
    }
    const marks = linkAt(view, 0).querySelectorAll(".kushi-link-mark");
    for (const mark of marks) expect(getComputedStyle(mark).color).toBe(INK_FAINT);
    for (const column of [1, 28]) {
      await placeCaret(view, 0, column);
      expect(shown(view, 0)).toBe("前面文字後面");
    }
    await placeCaret(view, 1, 0);
    expect(shown(view, 0)).toBe("前面文字後面");
  });

  test("moving the caret in with the arrow keys expands the link; moving out collapses it", async () => {
    const view = mount(`${LINE}\n下一行`);
    await placeCaret(view, 0, 29);
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    await view.settled();
    expect(shown(view, 0)).toBe(LINE);
    await userEvent.keyboard("{ArrowDown}");
    await view.settled();
    expect(shown(view, 0)).toBe("前面文字後面");
  });

  test("a selection that covers a link expands it, so what is highlighted is what is copied", async () => {
    const view = mount(`第一行\n${LINE}\n下一行`);
    view.select({ anchor: { line: 0, column: 1 }, focus: { line: 2, column: 1 } });
    await view.settled();
    expect(shown(view, 1)).toBe(LINE);
    expect(document.getSelection()?.toString()).toContain(LINE);
    let copied = "";
    document.addEventListener(
      "copy",
      (event) => (copied = event.clipboardData?.getData("text/plain") ?? ""),
      { once: true },
    );
    // The copy writes the real clipboard; hold it so no other file's copy
    // and paste is caught in between.
    await withClipboard(() => userEvent.copy());
    await view.settled();
    expect(copied).toBe(`一行\n${LINE}\n下`);
  });

  test("a bare URL is a link shown in full, in the same link colour", () => {
    const view = mount("見 https://example.com/a 這裡");
    const [line] = snapshotOf(view).lines;
    expect(line?.links.map(({ from, to }) => line.text.slice(from, to))).toEqual([
      "https://example.com/a",
    ]);
    expect(shown(view, 0)).toBe("見 https://example.com/a 這裡");
    const style = getComputedStyle(linkTextAt(view, 0));
    expect(style.color).toBe(LINK);
    expect(style.textDecorationLine).toBe("none");
  });

  test("Ctrl/Cmd+click opens the link in a new tab without moving the caret", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const view = mount(`${LINE}\n下一行`);
    await placeCaret(view, 1, 0);
    await userEvent.click(linkAt(view, 0), { modifiers: ["ControlOrMeta"] });
    await view.settled();
    expect(open).toHaveBeenCalledWith("https://example.com/", "_blank", "noopener,noreferrer");
    expect(view.state().selection).toEqual({
      anchor: { line: 1, column: 0 },
      focus: { line: 1, column: 0 },
    });
    expect(shown(view, 0)).toBe("前面文字後面");
  });

  test("a plain click only places the caret, which expands the link", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const view = mount(`${LINE}\n下一行`);
    await placeCaret(view, 1, 0);
    await userEvent.click(linkAt(view, 0));
    await view.settled();
    expect(view.state().selection.focus.line).toBe(0);
    expect(open).not.toHaveBeenCalled();
    expect(shown(view, 0)).toBe(LINE);
  });

  test("Ctrl/Cmd+click on a link that is not http(s) or mailto opens nothing", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const view = mount("[危險](javascript:alert(1))\n下一行");
    await placeCaret(view, 1, 0);
    await userEvent.click(linkAt(view, 0), { modifiers: ["ControlOrMeta"] });
    await view.settled();
    expect(open).not.toHaveBeenCalled();
  });
});

describe("internal links", () => {
  const NOTE = "見[[筆記]]、[[筆記|別名]]和[[筆記#標題]]。\n下一行";
  const COLLAPSED = ["筆記", "別名", "筆記 › 標題"];

  /** The elements drawing the links on `line`. */
  const linksAt = (view: EditorView, line: number): HTMLElement[] => [
    ...lineAt(view, line).querySelectorAll<HTMLElement>(".kushi-link"),
  ];

  /** What `link` shows on screen, each separator as what its ::before draws. */
  const drawn = (link: HTMLElement): string => {
    let text = "";
    const walker = document.createTreeWalker(link, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (node instanceof Element) {
        const before = getComputedStyle(node, "::before").content;
        // ::before's content is a quoted string, such as `" › "`.
        if (before !== "none" && before !== "normal") text += before.slice(1, -1);
      } else if (node.parentElement?.checkVisibility() === true) {
        text += node.textContent ?? "";
      }
    }
    return text;
  };

  test("[[note]] shows the note, [[note|alias]] the alias, [[note#heading]] 'note › heading', in the link colour", async () => {
    const view = mount(NOTE);
    await placeCaret(view, 1, 0);
    expect(snapshotOf(view).lines[0]?.text).toBe(NOTE.split("\n")[0]);
    expect(linksAt(view, 0).map(drawn)).toEqual(COLLAPSED);
    for (const link of linksAt(view, 0)) {
      const text = link.querySelector(".kushi-link-text") ?? panic("no link text");
      expect(getComputedStyle(text).color).toBe(LINK);
      expect(getComputedStyle(text).textDecorationLine).toBe("none");
    }
  });

  test("with the caret in it, an internal link shows its source, faint; leaving collapses it", async () => {
    const view = mount(NOTE);
    await placeCaret(view, 0, 20);
    const heading = linksAt(view, 0)[2] ?? panic("no third link");
    expect(drawn(heading)).toBe("[[筆記#標題]]");
    const separator = heading.querySelector(".kushi-link-separator") ?? panic("no separator");
    expect(getComputedStyle(separator).color).toBe(INK_FAINT);
    await placeCaret(view, 1, 0);
    expect(linksAt(view, 0).map(drawn)).toEqual(COLLAPSED);
  });

  test("moving the caret anywhere outside the links moves nothing", async () => {
    const lines = [
      ...NOTE.split("\n"),
      "  - 清單裡的 [[筆記#標題|別名]] 和 ![[圖.png]]",
      "最後一行。",
    ];
    const view = mount(lines.join("\n"));
    await placeCaret(view, 1, 0);
    await document.fonts.ready;
    const before = measureLayout(view.element);
    // Each line's columns outside its links and not right at their edges.
    const outside = [
      [0, 28],
      [0, 1, 2, 3],
      [4, 8, 22, 30, 34],
      [0, 5],
    ];
    for (const [line, columns] of outside.entries()) {
      for (const column of columns) {
        await placeCaret(view, line, column);
        expect(measureLayout(view.element), `at ${line}:${column}`).toEqual(before);
      }
    }
  });

  test("an embed ![[ ]] is plain text", () => {
    const view = mount("![[圖.png]]");
    expect(snapshotOf(view).lines[0]?.links).toEqual([]);
    expect(shown(view, 0)).toBe("![[圖.png]]");
  });

  test("a plain click only places the caret; Ctrl/Cmd+click opens nothing", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const view = mount(NOTE);
    await placeCaret(view, 1, 0);
    const [note, alias] = linksAt(view, 0);
    await userEvent.click(note ?? panic("no link"), { modifiers: ["ControlOrMeta"] });
    await view.settled();
    await userEvent.click(alias ?? panic("no link"));
    await view.settled();
    expect(view.state().selection.focus.line).toBe(0);
    expect(open).not.toHaveBeenCalled();
    expect(view.text()).toBe(NOTE);
  });
});

describe("links in task lines", () => {
  test("a link in a done task fades with the line; in an open task it keeps the link colour", async () => {
    const view = mount("- [x] 買[[牛奶]]和[麵包](https://example.com)\n- [ ] 買[[蛋]]\n下一行");
    await placeCaret(view, 2, 0);
    for (const text of lineAt(view, 0).querySelectorAll(".kushi-link-text")) {
      expect(getComputedStyle(text).color).toBe(INK_META);
    }
    expect(getComputedStyle(linkTextAt(view, 1)).color).toBe(LINK);
  });

  test("a link in a cancelled task fades with the line to ink-faint", async () => {
    const view = mount("- [-] 買[[牛奶]]和[麵包](https://example.com)\n下一行");
    await placeCaret(view, 1, 0);
    const texts = lineAt(view, 0).querySelectorAll(".kushi-link-text");
    expect(texts).toHaveLength(2);
    for (const text of texts) expect(getComputedStyle(text).color).toBe(INK_FAINT);
  });
});

describe("the link preview", () => {
  /** The open link preview, if any. */
  const openPreview = (): HTMLElement | null =>
    document.querySelector<HTMLElement>(".kushi-link-preview:popover-open");

  test("hovering a link half a second shows its URL and 編輯 below it, on raised paper", async () => {
    const view = mount(`${LINE}\n下一行`);
    await placeCaret(view, 1, 0);
    const shownAt = performance.now();
    await userEvent.hover(linkTextAt(view, 0));
    expect(openPreview()).toBeNull();
    await expect.poll(openPreview, { timeout: 2000 }).not.toBeNull();
    expect(performance.now() - shownAt).toBeGreaterThanOrEqual(450);
    const preview = openPreview() ?? panic("no preview");
    const url = preview.querySelector<HTMLElement>(".kushi-link-preview-url") ?? panic("no url");
    const edit = preview.querySelector("button") ?? panic("no 編輯");
    expect(url.textContent).toBe("https://example.com");
    expect(edit.textContent).toBe("編輯");
    expect(getComputedStyle(url).color).toBe("rgb(92, 90, 86)");
    expect(getComputedStyle(url).fontFamily).toBe("monospace");
    expect(getComputedStyle(edit).color).toBe("rgb(47, 111, 176)");
    const style = getComputedStyle(preview);
    expect(style.backgroundColor).toBe("rgb(255, 255, 255)");
    expect(style.borderTopColor).toBe(LINE_STRONG);
    expect(style.borderTopLeftRadius).toBe("6px");
    expect(style.boxShadow).not.toBe("none");
    const linkBox = linkTextAt(view, 0).getBoundingClientRect();
    const box = preview.getBoundingClientRect();
    expect(box.top).toBeGreaterThanOrEqual(linkBox.bottom);
    expect(box.top - linkBox.bottom).toBeLessThan(12);
    expect(Math.abs(box.left - linkBox.left)).toBeLessThan(1);
  });

  test("the preview stays while the mouse is on it, and hides once the mouse moves away", async () => {
    const view = mount(`${LINE}\n\n\n\n遠處`);
    await placeCaret(view, 4, 0);
    await userEvent.hover(linkTextAt(view, 0));
    await expect.poll(openPreview, { timeout: 2000 }).not.toBeNull();
    await userEvent.hover(openPreview() ?? panic("no preview"));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(openPreview()).not.toBeNull();
    await userEvent.hover(lineAt(view, 4));
    await expect.poll(openPreview, { timeout: 2000 }).toBeNull();
  });

  test("編輯 puts the caret in the URL, which expands the link", async () => {
    const view = mount(`${LINE}\n下一行`);
    await placeCaret(view, 1, 0);
    await userEvent.hover(linkTextAt(view, 0));
    await expect.poll(openPreview, { timeout: 2000 }).not.toBeNull();
    await userEvent.click(openPreview()?.querySelector("button") ?? panic("no 編輯"));
    await view.settled();
    expect(view.state().selection).toEqual({
      anchor: { line: 0, column: 26 },
      focus: { line: 0, column: 26 },
    });
    expect(shown(view, 0)).toBe(LINE);
    expect(document.activeElement).toBe(view.element);
    await expect.poll(openPreview).toBeNull();
    await userEvent.keyboard("/a");
    await view.settled();
    expect(view.text()).toBe("前面[文字](https://example.com/a)後面\n下一行");
  });

  test("a URL in angle brackets: 編輯 puts the caret before the >", async () => {
    const view = mount("[a](<https://x.org/a)>)\n下一行");
    await placeCaret(view, 1, 0);
    await userEvent.hover(linkTextAt(view, 0));
    await expect.poll(openPreview, { timeout: 2000 }).not.toBeNull();
    expect(openPreview()?.querySelector(".kushi-link-preview-url")?.textContent).toBe(
      "https://x.org/a)",
    );
    await userEvent.click(openPreview()?.querySelector("button") ?? panic("no 編輯"));
    await view.settled();
    expect(view.state().selection.focus).toEqual({ line: 0, column: 21 });
  });
});

describe("pasting a URL", () => {
  /** Pastes `text` as plain text, the way the browser fires a paste; says whether it was taken over. */
  const paste = (view: EditorView, text: string): boolean => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    // Firefox drops `clipboardData` given to the constructor of an event a
    // page makes, so it is set on the event itself.
    Object.defineProperty(event, "clipboardData", { value: data });
    view.element.dispatchEvent(event);
    return event.defaultPrevented;
  };

  test("over selected text, links that text to the URL", async () => {
    const view = mount("讀這篇文章\n下一行");
    view.select({ anchor: { line: 0, column: 1 }, focus: { line: 0, column: 3 } });
    paste(view, "https://example.com/a");
    await view.settled();
    expect(view.text()).toBe("讀[這篇](https://example.com/a)文章\n下一行");
    expect(view.state().selection).toEqual({
      anchor: { line: 0, column: 28 },
      focus: { line: 0, column: 28 },
    });
    await placeCaret(view, 1, 0);
    expect(shown(view, 0)).toBe("讀這篇文章");
  });

  test("at a caret, pastes the URL itself", () => {
    const view = mount("見。");
    view.select({ anchor: { line: 0, column: 1 }, focus: { line: 0, column: 1 } });
    paste(view, "https://example.com");
    expect(view.text()).toBe("見https://example.com。");
  });

  test("during a composition, leaves the paste to the browser and links nothing", () => {
    const view = mount("讀這篇文章");
    view.select({ anchor: { line: 0, column: 1 }, focus: { line: 0, column: 3 } });
    view.element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(paste(view, "https://example.com/a")).toBe(false);
    expect(view.text()).toBe("讀這篇文章");
  });
});
