import { afterEach, describe, expect, test, vi } from "vitest";
import { cdp, userEvent } from "vitest/browser";
import { childPath } from "../../core/vault/index.ts";
import { ok, panic } from "../../lib/result/index.ts";
import type { EditorView } from "./index.ts";
import { caret } from "../core/index.ts";
import {
  type FakeVault,
  fakeVault,
  inChromium,
  lineAt,
  measureLayout,
  mountForTest,
  mouse,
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
const INK_META = "rgb(154, 151, 146)";

/** A PNG `width` by `height`, filled with one colour. */
const png = async (width: number, height: number): Promise<Uint8Array<ArrayBuffer>> => {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d") ?? panic("no 2d context");
  context.fillStyle = "#8a6a4a";
  context.fillRect(0, 0, width, height);
  const blob = await canvas.convertToBlob({ type: "image/png" });
  return new Uint8Array(await blob.arrayBuffer());
};

const NOTE_PATH = childPath(undefined, "筆記/旅行.md");

const mount = (text: string, vault: FakeVault): EditorView =>
  mountForTest(text, {
    linkFiles: vault.linkFiles,
    images: {
      files: vault.linkFiles,
      notePath: NOTE_PATH,
      read: vault.readImage,
    },
  });

/** The images drawn below line `line`, once decoded. */
const imagesBelow = (view: EditorView, line: number): HTMLImageElement[] => {
  const figures = lineAt(view, line).nextElementSibling;
  return figures?.classList.contains("kushi-figures") === true
    ? Array.from(figures.querySelectorAll("img"))
    : [];
};

/** The natural sizes of the images below line `line`. */
const sizesBelow = (view: EditorView, line: number): string[] =>
  imagesBelow(view, line).map((image) => `${image.naturalWidth}x${image.naturalHeight}`);

describe("image embeds", () => {
  test("![[a.png]] shows the vault's image below its line", async () => {
    const vault = fakeVault({ "附件/a.png": await png(40, 30), "b.png": await png(20, 10) });
    const view = mount("![[a.png]]\n文字", vault);
    await expect.poll(() => sizesBelow(view, 0)).toEqual(["40x30"]);
    expect(snapshotOf(view).lines[0]?.text).toBe("![[a.png]]");
    expect(view.text()).toBe("![[a.png]]\n文字");
  });

  test("![[a note]] and ![[x.pdf]] stay plain text, with nothing below them", async () => {
    const vault = fakeVault({
      "某筆記.md": "unreadable",
      "x.pdf": "unreadable",
      "a.png": await png(40, 30),
    });
    const view = mount("![[某筆記]]\n![[x.pdf]]\n![[a.png]]", vault);
    // An embed's file is read as its figure is drawn, on mounting; the image
    // shown below line 2 means reading is done, and only a.png was read.
    await expect.poll(() => sizesBelow(view, 2)).toEqual(["40x30"]);
    expect(snapshotOf(view).lines.map(({ embeds }) => embeds)).toEqual([[], [], ["a.png"]]);
    expect(vault.reads).toEqual(["a.png"]);
  });
});

/** A 50 by 40 PNG served by the test server, as a web image is. */
const WEB_IMAGE = new URL("./test-images/web-50x40.png", import.meta.url).href;

/** The text of the box of each figure below line `line`. */
const boxesBelow = (view: EditorView, line: number): (string | null)[] =>
  Array.from(
    lineAt(view, line).nextElementSibling?.querySelectorAll(".kushi-figure-failed") ?? [],
  ).map((box) => box.textContent);

describe("![alt](destination) embeds", () => {
  test("a path from the vault's root, or from the note's folder with ./ or ../, shows the vault's image", async () => {
    const vault = fakeVault({
      "附件/a.png": await png(40, 30),
      "筆記/b.png": await png(30, 20),
      "c.png": await png(20, 10),
    });
    const view = mount("![說明](附件/a.png)\n![說明](./b.png)\n![說明](../c.png)", vault);
    await expect
      .poll(() => [0, 1, 2].map((line) => sizesBelow(view, line)))
      .toEqual([["40x30"], ["30x20"], ["20x10"]]);
    expect(view.text()).toBe("![說明](附件/a.png)\n![說明](./b.png)\n![說明](../c.png)");
  });

  test("%20 and < > both find a name with a space", async () => {
    const vault = fakeVault({ "我的 照片.png": await png(40, 30) });
    const view = mount("![說明](我的%20照片.png) ![說明](<我的 照片.png>)", vault);
    await expect.poll(() => sizesBelow(view, 0)).toEqual(["40x30", "40x30"]);
    expect(vault.reads).toEqual(["我的 照片.png"]);
  });

  test("a path that names no file says it is not found, by the name it writes", async () => {
    const view = mount(
      "![說明](附件/沒有.png)\n![說明](<我的 照片.png>)\n![[附件/也沒有.png]]",
      fakeVault({}),
    );
    await expect
      .poll(() => [0, 1, 2].map((line) => boxesBelow(view, line)))
      .toEqual([["找不到 沒有.png"], ["找不到 我的 照片.png"], ["找不到 也沒有.png"]]);
  });

  test("a name with %20 is shown decoded when not found", async () => {
    const view = mount("![說明](附件/我的%20照片.png)", fakeVault({}));
    await expect.poll(() => boxesBelow(view, 0)).toEqual(["找不到 我的 照片.png"]);
  });

  test("a line of them only hides its source while the caret is elsewhere", async () => {
    const vault = fakeVault({ "a.png": await png(40, 30) });
    const view = mount("第一行\n![說明](a.png)", vault);
    await placeCaret(view, 0, 0);
    await expect.poll(() => sizesBelow(view, 1)).toEqual(["40x30"]);
    expect(getComputedStyle(lineAt(view, 1)).opacity).toBe("0");
    await placeCaret(view, 1, 0);
    expect(getComputedStyle(lineAt(view, 1)).opacity).toBe("1");
  });
});

describe("web images", () => {
  test("![說明](http://…) shows the image the URL serves, without reading the vault", async () => {
    const vault = fakeVault({});
    const view = mount(`![說明](${WEB_IMAGE})\n看 ![](${WEB_IMAGE}) 這張`, vault);
    await expect.poll(() => sizesBelow(view, 0)).toEqual(["50x40"]);
    await expect.poll(() => sizesBelow(view, 1)).toEqual(["50x40"]);
    expect(imagesBelow(view, 0)[0]?.src).toBe(WEB_IMAGE);
    expect(vault.reads).toEqual([]);
  });

  test("a scheme other than http: or https: is never loaded and cannot be loaded", async () => {
    const view = mount("![](javascript:alert(1))\n![](file:///etc/a.png)", fakeVault({}));
    await expect
      .poll(() => [boxesBelow(view, 0), boxesBelow(view, 1)])
      .toEqual([["無法載入 alert(1)"], ["無法載入 a.png"]]);
    expect(view.element.querySelector("img")).toBeNull();
  });

  test("a URL that fails to load says it cannot be loaded, by its file name or else its host", async () => {
    // Port 1 is a bad port in the Fetch standard: the browser fails the load
    // at once, without a request. A missing file on the test server would not
    // do: Vite answers it with the app's index.html, which under load and
    // beside other test files can take seconds (issue #119).
    const broken = "http://localhost:1/images/not%20there.png?size=2";
    const host = `${new URL(import.meta.url).origin}/`;
    const view = mount(`![說明](${broken})\n![說明](${host})`, fakeVault({}));
    await expect
      .poll(() => [boxesBelow(view, 0), boxesBelow(view, 1)])
      .toEqual([["無法載入 not there.png"], [`無法載入 ${new URL(host).hostname}`]]);
  });

  test("shows even before the vault is listed", async () => {
    const view = mountForTest(`![](${WEB_IMAGE})`, {
      images: {
        files: { current: () => undefined, onChange: () => () => {} },
        notePath: NOTE_PATH,
        read: () => new Promise(() => {}),
      },
    });
    await expect.poll(() => sizesBelow(view, 0)).toEqual(["50x40"]);
  });
});

describe("the source of a line of embeds only", () => {
  test("hides while the caret is elsewhere and shows with the caret anywhere on the line, moving nothing", async () => {
    const vault = fakeVault({ "a.png": await png(40, 30), "b.png": await png(30, 20) });
    const view = mount("第一行\n![[a.png]] ![[b.png]]\n第三行", vault);
    await placeCaret(view, 0, 0);
    await expect.poll(() => sizesBelow(view, 1)).toEqual(["40x30", "30x20"]);
    await document.fonts.ready;
    expect(getComputedStyle(lineAt(view, 1)).opacity).toBe("0");
    const before = measureLayout(view.element);
    const imagesBefore = imagesBelow(view, 1).map((image) => image.getBoundingClientRect().top);
    for (const column of [0, 5, 10, 21]) {
      await placeCaret(view, 1, column);
      expect(getComputedStyle(lineAt(view, 1)).opacity, `at ${column}`).toBe("1");
      expect(measureLayout(view.element), `at ${column}`).toEqual(before);
      expect(imagesBelow(view, 1).map((image) => image.getBoundingClientRect().top)).toEqual(
        imagesBefore,
      );
    }
    await placeCaret(view, 2, 1);
    expect(getComputedStyle(lineAt(view, 1)).opacity).toBe("0");
    expect(measureLayout(view.element)).toEqual(before);
  });

  test("an embed among text is always shown, faint, its image below the whole line", async () => {
    const vault = fakeVault({ "a.png": await png(40, 30) });
    const view = mount("看這張 ![[a.png]] 很美\n下一行", vault);
    await placeCaret(view, 1, 0);
    await expect.poll(() => sizesBelow(view, 0)).toEqual(["40x30"]);
    const line = lineAt(view, 0);
    expect(getComputedStyle(line).opacity).toBe("1");
    const source = line.querySelector(".kushi-mark") ?? panic("no faint source");
    expect(source.textContent).toBe("![[a.png]]");
    expect(getComputedStyle(source).color).toBe(INK_FAINT);
    const image = imagesBelow(view, 0)[0] ?? panic("no image");
    expect(image.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      line.getBoundingClientRect().bottom,
    );
  });
});

/** The figures drawn below line `line`. */
const figuresBelow = (view: EditorView, line: number): HTMLElement[] =>
  Array.from(
    lineAt(view, line).nextElementSibling?.querySelectorAll<HTMLElement>(".kushi-figure") ?? [],
  );

const rectOf = (element: Element) => element.getBoundingClientRect();

describe("how images are laid out", () => {
  test("several on one line sit side by side in order, and wrap when the column is full", async () => {
    const vault = fakeVault({
      "a.png": await png(100, 40),
      "b.png": await png(120, 40),
      "c.png": await png(700, 40),
    });
    const view = mount("![[b.png]] ![[a.png]] ![[c.png]]", vault);
    await expect.poll(() => sizesBelow(view, 0)).toEqual(["120x40", "100x40", "700x40"]);
    const [b, a, c] = imagesBelow(view, 0).map(rectOf);
    expect(a?.top).toBe(b?.top);
    expect(a?.left).toBeGreaterThan(b?.right ?? Infinity);
    expect(c?.top).toBeGreaterThan(a?.bottom ?? Infinity);
  });

  test("an image is never wider than the text column, and a small one is not enlarged", async () => {
    const vault = fakeVault({ "wide.png": await png(2000, 1000), "small.png": await png(16, 12) });
    const view = mount("![[wide.png]]\n![[small.png]]", vault);
    await expect.poll(() => sizesBelow(view, 1)).toEqual(["16x12"]);
    await expect.poll(() => sizesBelow(view, 0)).toEqual(["2000x1000"]);
    const column = rectOf(view.element).width;
    const wide = rectOf(imagesBelow(view, 0)[0] ?? panic("no wide image"));
    expect(wide.width).toBeCloseTo(column, 0);
    expect(wide.height).toBeCloseTo(column / 2, 0);
    const small = rectOf(imagesBelow(view, 1)[0] ?? panic("no small image"));
    expect([small.width, small.height]).toEqual([16, 12]);
  });

  test("an image seen before keeps its place before it loads again", async () => {
    const vault = fakeVault({ "seen.png": await png(64, 48) });
    const first = mount("![[seen.png]]", vault);
    await expect.poll(() => sizesBelow(first, 0)).toEqual(["64x48"]);
    await unmountAll();
    const view = mountForTest("![[seen.png]]", {
      linkFiles: vault.linkFiles,
      images: {
        files: vault.linkFiles,
        notePath: NOTE_PATH,
        read: () => new Promise(() => {}),
      },
    });
    const figure = figuresBelow(view, 0)[0] ?? panic("no figure");
    expect([rectOf(figure).width, rectOf(figure).height]).toEqual([64, 48]);
  });
});

describe("loading", () => {
  test("an image embedded twice is read once, and its URL revoked once nothing shows it", async () => {
    const revoked = vi.spyOn(URL, "revokeObjectURL");
    const vault = fakeVault({ "a.png": await png(40, 30) });
    const view = mount("![[a.png]]\n看 ![[A.PNG]] 兩次 ![[a.png]]", vault);
    await expect.poll(() => sizesBelow(view, 1)).toEqual(["40x30", "40x30"]);
    await expect.poll(() => sizesBelow(view, 0)).toEqual(["40x30"]);
    expect(vault.reads).toEqual(["a.png"]);
    const url = imagesBelow(view, 0)[0]?.src;
    expect(new Set(imagesBelow(view, 1).map((image) => image.src))).toEqual(new Set([url]));
    expect(revoked).not.toHaveBeenCalled();
    view.destroy();
    await expect.poll(() => revoked.mock.calls).toEqual([[url]]);
  });

  test("deleting an embed's source takes its image away, and revokes its URL", async () => {
    const revoked = vi.spyOn(URL, "revokeObjectURL");
    const vault = fakeVault({ "a.png": await png(40, 30) });
    const view = mount("看 ![[a.png]]", vault);
    await expect.poll(() => sizesBelow(view, 0)).toEqual(["40x30"]);
    await placeCaret(view, 0, 12);
    for (let index = 0; index < 10; index++) await userEvent.keyboard("{Backspace}");
    await view.settled();
    expect(view.text()).toBe("看 ");
    expect(snapshotOf(view).lines[0]?.embeds).toEqual([]);
    await expect.poll(() => revoked.mock.calls.length).toBe(1);
  });

  test("a file added to the vault later shows once the vault is listed again", async () => {
    const vault = fakeVault({});
    const view = mount("![[新.png]]", vault);
    await expect.poll(() => figuresBelow(view, 0)[0]?.textContent).toBe("找不到 新.png");
    vault.add("附件/新.png", await png(30, 30));
    await expect.poll(() => sizesBelow(view, 0)).toEqual(["30x30"]);
  });

  test("a listed file gone when read is read again once the vault is listed again", async () => {
    const vault = fakeVault({ "a.png": "gone" });
    const view = mount("![[a.png]]", vault);
    await expect.poll(() => figuresBelow(view, 0)[0]?.textContent).toBe("找不到 a.png");
    vault.add("a.png", await png(30, 30));
    await expect.poll(() => sizesBelow(view, 0)).toEqual(["30x30"]);
  });
});

describe("scrolling", () => {
  test("an image above the line being read, finishing loading, does not push that line away", async () => {
    const bytes = await png(60, 400);
    let finish = () => {};
    const below = Array.from({ length: 80 }, (_, index) => `第 ${index + 1} 行`);
    const view = mountForTest(["![[a.png]]", ...below].join("\n"), {
      images: {
        files: fakeVault({ "a.png": bytes }).linkFiles,
        notePath: NOTE_PATH,
        read: () =>
          new Promise((resolve) => {
            finish = () => resolve(ok(bytes));
          }),
      },
    });
    await document.fonts.ready;
    const read = lineAt(view, 60);
    read.scrollIntoView({ block: "center" });
    expect(window.scrollY).toBeGreaterThan(0);
    const before = read.getBoundingClientRect().top;
    finish();
    await expect.poll(() => imagesBelow(view, 0)).toHaveLength(1);
    expect(rectOf(imagesBelow(view, 0)[0] ?? panic("no image")).height).toBe(400);
    // Scroll anchoring adjusts the scroll position at the next layout.
    await new Promise(requestAnimationFrame);
    expect(read.getBoundingClientRect().top).toBe(before);
    window.scrollTo(0, 0);
  });
});

describe("a figure that cannot show its image", () => {
  test("says the file is not found, or cannot be loaded, in boxes of one fixed height", async () => {
    const vault = fakeVault({
      "壞.png": "unreadable",
      "假.png": new Uint8Array([1, 2, 3]),
    });
    const view = mount("![[沒有.png]]\n![[壞.png]]\n![[假.png]]", vault);
    const texts = () => [0, 1, 2].map((line) => figuresBelow(view, line)[0]?.textContent);
    await expect.poll(texts).toEqual(["找不到 沒有.png", "無法載入 壞.png", "無法載入 假.png"]);
    const boxes = [0, 1, 2].map((line) =>
      rectOf(figuresBelow(view, line)[0]?.firstElementChild ?? panic("no box")),
    );
    expect(new Set(boxes.map((box) => box.height)).size).toBe(1);
    expect(boxes[0]?.height).toBeGreaterThan(20);
    const style = getComputedStyle(figuresBelow(view, 0)[0]?.firstElementChild ?? panic("no box"));
    expect(style.color).toBe(INK_META);
  });

  test("fixing the file name shows the image at once", async () => {
    const vault = fakeVault({ "a.png": await png(40, 30) });
    const view = mount("看 ![[b.png]]", vault);
    await expect.poll(() => figuresBelow(view, 0)[0]?.textContent).toBe("找不到 b.png");
    view.select({ anchor: { line: 0, column: 5 }, focus: { line: 0, column: 6 } });
    await userEvent.keyboard("a");
    await view.settled();
    expect(view.text()).toBe("看 ![[a.png]]");
    await expect.poll(() => sizesBelow(view, 0)).toEqual(["40x30"]);
  });
});

describe("editing around images", () => {
  test("clicking an image puts the caret at the end of its line, showing the source", async () => {
    const vault = fakeVault({ "a.png": await png(80, 60), "b.png": await png(80, 60) });
    const view = mount("第一行\n![[a.png]] ![[b.png]]\n第三行", vault);
    await placeCaret(view, 0, 0);
    await expect.poll(() => sizesBelow(view, 1)).toHaveLength(2);
    const image = rectOf(imagesBelow(view, 1)[1] ?? panic("no image"));
    await mouse.click(image.left + 10, image.top + 10);
    await view.settled();
    expect(view.state().selection).toEqual(caret(1, 21));
    expect(getComputedStyle(lineAt(view, 1)).opacity).toBe("1");
    expect(document.activeElement).toBe(view.element);
  });

  test("the up and down arrows pass over images to the text above and below", async () => {
    const vault = fakeVault({ "a.png": await png(80, 60) });
    const view = mount("第一行\n看 ![[a.png]]\n第三行\n![[a.png]]\n第五行", vault);
    await expect.poll(() => sizesBelow(view, 3)).toHaveLength(1);
    // Column 0, so the caret never lands right after a ![[, where ↑↓ choose a link suggestion.
    await placeCaret(view, 0, 0);
    const lines: number[] = [];
    for (let step = 0; step < 4; step++) {
      await userEvent.keyboard("{ArrowDown}");
      await view.settled();
      lines.push(view.state().selection.focus.line);
    }
    for (let step = 0; step < 4; step++) {
      await userEvent.keyboard("{ArrowUp}");
      await view.settled();
      lines.push(view.state().selection.focus.line);
    }
    expect(lines).toEqual([1, 2, 3, 4, 3, 2, 1, 0]);
  });

  test("copying puts the source on the clipboard, not the image", async () => {
    const vault = fakeVault({ "a.png": await png(40, 30) });
    const view = mount("前\n![[a.png]]\n後", vault);
    await expect.poll(() => sizesBelow(view, 1)).toHaveLength(1);
    view.select({ anchor: { line: 0, column: 0 }, focus: { line: 2, column: 1 } });
    await view.settled();
    await withClipboard(async () => {
      await userEvent.copy();
      await view.settled();
      await placeCaret(view, 2, 1);
      await userEvent.paste();
      await view.settled();
    });
    expect(view.text()).toBe("前\n![[a.png]]\n後前\n![[a.png]]\n後");
    await expect.poll(() => sizesBelow(view, 3)).toHaveLength(1);
  });

  test("undo and redo take the image away and bring it back", async () => {
    const vault = fakeVault({ "a.png": await png(40, 30) });
    const view = mount("", vault);
    await userEvent.keyboard("![[[[a.png]]");
    await view.settled();
    expect(view.text()).toBe("![[a.png]]");
    await expect.poll(() => sizesBelow(view, 0)).toEqual(["40x30"]);
    await userEvent.keyboard("{Control>}z{/Control}");
    await view.settled();
    expect(view.text()).toBe("");
    expect(snapshotOf(view).lines[0]?.embeds).toEqual([]);
    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    await view.settled();
    expect(view.text()).toBe("![[a.png]]");
    await expect.poll(() => sizesBelow(view, 0)).toEqual(["40x30"]);
  });
});

/** Shows `text` as the composition in progress, the way an IME does for each key. */
const compose = (text: string) =>
  cdp().send("Input.imeSetComposition", {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });

/** Ends the composition with `text`, as picking a candidate does. */
const commit = (text: string) => cdp().send("Input.insertText", { text });

describe.runIf(inChromium)("composing on a line with images", () => {
  test.each([
    { text: "看這張 ![[a.png]] 很美", column: 2 },
    { text: "![[a.png]] ![[沒有.png]]", column: 10 },
  ])(
    "keeps its images, boxes and source in place, never redrawn: $text",
    async ({ text, column }) => {
      const vault = fakeVault({ "a.png": await png(80, 60) });
      const view = mount(`${text}\n下一行`, vault);
      await expect.poll(() => sizesBelow(view, 0)).toEqual(["80x60"]);
      await placeCaret(view, 0, column);
      const figures = figuresBelow(view, 0).map((figure) => figure.firstElementChild);
      const before = measureLayout(view.element);
      const opacity = getComputedStyle(lineAt(view, 0)).opacity;
      expect(opacity).toBe("1");
      await compose("ㄓ");
      await compose("ㄓㄨˋ");
      expect(figuresBelow(view, 0).map((figure) => figure.firstElementChild)).toEqual(figures);
      expect(getComputedStyle(lineAt(view, 0)).opacity).toBe(opacity);
      await commit("注");
      expect(view.text()).toBe(`${text.slice(0, column)}注${text.slice(column)}\n下一行`);
      // The line is redrawn once the composition ends, its image taken over as it is;
      // a box is drawn again at once, before the next frame.
      const after = figuresBelow(view, 0).map((figure) => figure.firstElementChild);
      expect(after[0]).toBe(figures[0]);
      expect(after.map((child) => child?.outerHTML)).toEqual(
        figures.map((child) => child?.outerHTML),
      );
      expect(measureLayout(view.element).slice(1)).toEqual(before.slice(1));
    },
  );
});

/** The drawn width and height of `element`, in whole pixels. */
const drawnSize = (element: Element): [number, number] => {
  const rect = rectOf(element);
  return [Math.round(rect.width), Math.round(rect.height)];
};

describe("an embed's size", () => {
  test("|300 sets the width, the height following; |300x200 sets both", async () => {
    const vault = fakeVault({ "a.png": await png(60, 40) });
    const view = mount("![[a.png|300]]\n![[a.png|300x100]]\n![[a.png|abc]]", vault);
    await expect
      .poll(() => [0, 1, 2].map((line) => imagesBelow(view, line).length))
      .toEqual([1, 1, 1]);
    expect(drawnSize(imagesBelow(view, 0)[0] ?? panic("no image"))).toEqual([300, 200]);
    expect(drawnSize(imagesBelow(view, 1)[0] ?? panic("no image"))).toEqual([300, 100]);
    expect(drawnSize(imagesBelow(view, 2)[0] ?? panic("no image"))).toEqual([60, 40]);
  });

  test("![說明|300](…) and ![說明|300x200](http://…) set it the same way", async () => {
    const vault = fakeVault({ "a.png": await png(60, 40) });
    const view = mount(`![說明|300](a.png)\n![|200x100](${WEB_IMAGE})\n![說明|abc](a.png)`, vault);
    await expect
      .poll(() => [0, 1, 2].map((line) => imagesBelow(view, line).length))
      .toEqual([1, 1, 1]);
    expect(drawnSize(imagesBelow(view, 0)[0] ?? panic("no image"))).toEqual([300, 200]);
    expect(drawnSize(imagesBelow(view, 1)[0] ?? panic("no image"))).toEqual([200, 100]);
    expect(drawnSize(imagesBelow(view, 2)[0] ?? panic("no image"))).toEqual([60, 40]);
  });

  test("a size wider than the text column shrinks to it, keeping its proportions", async () => {
    const vault = fakeVault({ "a.png": await png(60, 40) });
    const view = mount("![[a.png|5000]]\n![[a.png|5000x1000]]", vault);
    await expect.poll(() => [0, 1].map((line) => imagesBelow(view, line).length)).toEqual([1, 1]);
    const column = Math.round(rectOf(view.element).width);
    expect(drawnSize(imagesBelow(view, 0)[0] ?? panic("no image"))).toEqual([
      column,
      Math.round((column * 2) / 3),
    ]);
    expect(drawnSize(imagesBelow(view, 1)[0] ?? panic("no image"))).toEqual([
      column,
      Math.round(column / 5),
    ]);
  });

  test("an image with a width and a height keeps its place while it loads, so no line below moves", async () => {
    const bytes = await png(60, 40);
    let finish = () => {};
    const view = mountForTest("![[新.png|300x200]]\n下一行\n再下一行", {
      images: {
        files: fakeVault({ "新.png": bytes }).linkFiles,
        notePath: NOTE_PATH,
        read: () =>
          new Promise((resolve) => {
            finish = () => resolve(ok(bytes));
          }),
      },
    });
    await document.fonts.ready;
    expect(drawnSize(figuresBelow(view, 0)[0] ?? panic("no figure"))).toEqual([300, 200]);
    const before = measureLayout(view.element);
    finish();
    await expect.poll(() => imagesBelow(view, 0)).toHaveLength(1);
    expect(measureLayout(view.element)).toEqual(before);
  });

  test("a width alone keeps its place while it loads when the image was seen before", async () => {
    const vault = fakeVault({ "seen.png": await png(60, 40) });
    const first = mount("![[seen.png]]", vault);
    await expect.poll(() => sizesBelow(first, 0)).toEqual(["60x40"]);
    await unmountAll();
    const view = mountForTest("![[seen.png|300]]", {
      linkFiles: vault.linkFiles,
      images: {
        files: vault.linkFiles,
        notePath: NOTE_PATH,
        read: () => new Promise(() => {}),
      },
    });
    expect(drawnSize(figuresBelow(view, 0)[0] ?? panic("no figure"))).toEqual([300, 200]);
  });

  test("changing the size redraws the image at the new size at once", async () => {
    const vault = fakeVault({ "a.png": await png(60, 40) });
    const view = mount("看 ![[a.png|300]]", vault);
    await expect.poll(() => imagesBelow(view, 0)).toHaveLength(1);
    const image = imagesBelow(view, 0)[0];
    view.select({ anchor: { line: 0, column: 11 }, focus: { line: 0, column: 12 } });
    await userEvent.keyboard("1");
    await view.settled();
    expect(view.text()).toBe("看 ![[a.png|100]]");
    expect(imagesBelow(view, 0)[0]).toBe(image);
    expect(drawnSize(image ?? panic("no image"))).toEqual([100, 67]);
  });
});
