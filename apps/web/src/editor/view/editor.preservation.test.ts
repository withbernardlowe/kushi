import { afterEach, describe, expect, test } from "vitest";
import { cdp, userEvent } from "vitest/browser";
import { COFFEE_CUP_PNG } from "@kushi/core/core/vault/sample-images.ts";
import { childPath } from "@kushi/core/core/vault/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import type { EditorView } from "./index.ts";
import {
  fakeVault,
  lineAt,
  mountForTest,
  placeCaret,
  inChromium,
  unmountAll,
  whileRunning,
} from "./testing.ts";

afterEach(unmountAll);

// Story 63: however a note is drawn, what is saved is exactly what was
// read. Every format the editor draws differently from its source is here:
// hidden source, generated ` › `, boxes, hanging marks, the copy button,
// embedded images and the boxes of ones that are not found or not loaded.
const NOTE = [
  "---",
  "title: 筆記",
  "tags:",
  "  - a",
  "---",
  "# 標題 [連結](https://a.com) #",
  "## 二 [[筆記#章節]] 與 [[筆記#章節|別名]]",
  '正文 **粗** *斜* ==標記== ~~刪除~~ `code` [書](<https://a.com/b c> "t") https://b.com 。',
  "- 項目",
  "    - 縮排四格",
  "1. 一",
  "10) 十",
  "- [ ] 任務 [[每日筆記]]",
  "- [x] 完成",
  "> 引用 [連結](https://a.com)",
  "> > - [ ] 引用裡的任務",
  "| a | b |",
  "|---|:-:|",
  "---",
  "```sh",
  "# 不是標題",
  "```",
  "![[圖片.png]]  ",
  "看 ![[不在.png]] 和 ![[圖片.png|300]] ![[圖片.png|120x80]]",
  '![說明](附件/圖片.png) 與 ![](<不在 這裡.png> "t") ![](javascript:x)',
  "\t結尾沒有換行",
].join("\r\n");

/**
 * How many arrow key presses go to the browser in one call. Kept small: once
 * sent, a batch cannot be stopped, so after a timeout up to this many presses
 * still reach the next test.
 */
const KEYS_PER_BATCH = 10;

/** Mounts `text` with the images it embeds drawn, as the app does. */
const mount = (text: string): EditorView => {
  const vault = fakeVault({ "附件/圖片.png": COFFEE_CUP_PNG });
  return mountForTest(text, {
    linkFiles: vault.linkFiles,
    images: {
      files: vault.linkFiles,
      notePath: childPath(undefined, "筆記.md"),
      read: vault.readImage,
    },
  });
};

/** Shows `text` as the composition in progress, the way an IME does for each key. */
const compose = (text: string) =>
  cdp().send("Input.imeSetComposition", {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });

/** Ends the composition with `text`, as picking a candidate does. */
const commit = (text: string) => cdp().send("Input.insertText", { text });

/** `NOTE` with `inserted` put at `column` of line `line`. */
const noteWith = (line: number, column: number, inserted: string): string =>
  NOTE.split("\r\n")
    .map((text, index) =>
      index === line ? text.slice(0, column) + inserted + text.slice(column) : text,
    )
    .join("\r\n");

describe("a note with every format, read and written back (story 63)", () => {
  test("is the same byte for byte once loaded", () => {
    expect(mount(NOTE).text()).toBe(NOTE);
  });

  test("is the same after the caret visits every column, expanding and collapsing every link", async ({
    signal,
  }) => {
    const view = mount(NOTE);
    const lines = view.state().note.lines;
    for (const [line, { text }] of lines.entries()) {
      for (const column of whileRunning(signal, text.length + 1)) {
        await placeCaret(view, line, column);
      }
    }
    expect(view.text()).toBe(NOTE);
  });

  // Some 600 presses, sent in batches to save calls to the browser. That
  // only halves the time: most of it is the browser handling each press, so
  // under load (other browser test files beside it) the walk still runs past
  // the default timeout, so it gets more room.
  const WALK_TIMEOUT_MS = 60_000;

  test(
    "is the same after the arrow keys walk through all of it",
    async ({ signal }) => {
      const view = mount(NOTE);
      await placeCaret(view, 0, 0);
      for (const _ of whileRunning(signal, Math.ceil(NOTE.length / KEYS_PER_BATCH))) {
        await userEvent.keyboard(`{ArrowRight>${KEYS_PER_BATCH}/}`);
      }
      for (const _ of whileRunning(signal, 3)) {
        await userEvent.keyboard(`{ArrowUp>${KEYS_PER_BATCH}/}`);
      }
      await view.settled();
      expect(view.text()).toBe(NOTE);
    },
    WALK_TIMEOUT_MS,
  );

  test.runIf(inChromium)(
    "composing in a line with collapsed links and a › gives exactly the composed text",
    async () => {
      const view = mount(NOTE);
      // After 二, before the internal links: they stay collapsed, the › drawn.
      await placeCaret(view, 6, 4);
      expect(
        getComputedStyle(
          lineAt(view, 6).querySelector(".kushi-link-separator") ?? panic("no ›"),
          "::before",
        ).content,
      ).toContain("›");
      await compose("ㄓㄨˋ");
      await compose("注音");
      await commit("注音");
      await view.settled();
      expect(view.text()).toBe(noteWith(6, 4, "注音"));
    },
  );

  test.runIf(inChromium)(
    "composing in a heading's text, with its # hidden, gives exactly the composed text",
    async () => {
      const view = mount(NOTE);
      await placeCaret(view, 5, 4);
      await compose("字");
      await commit("字");
      await view.settled();
      expect(view.text()).toBe(noteWith(5, 4, "字"));
    },
  );

  test.runIf(inChromium)(
    "composing in a code block and next to it never reads its copy button",
    async () => {
      const view = mount(NOTE);
      for (const [line, column] of [
        [20, 2],
        [21, 3],
        [22, 0],
      ] as const) {
        await placeCaret(view, line, column);
        await compose("ㄗ");
        await commit("字");
      }
      await view.settled();
      const expected = NOTE.split("\r\n")
        .with(20, "# 字不是標題")
        .with(21, "```字")
        .with(22, "字![[圖片.png]]  ")
        .join("\r\n");
      expect(view.text()).toBe(expected);
    },
  );

  test.runIf(inChromium)(
    "composing in lines of embeds, next to their images and boxes, gives exactly the composed text",
    async () => {
      const view = mount(NOTE);
      await expect.poll(() => view.element.querySelectorAll(".kushi-figure img").length).toBe(4);
      for (const [line, column] of [
        [22, 13],
        [23, 2],
      ] as const) {
        await placeCaret(view, line, column);
        await compose("ㄗ");
        await commit("字");
      }
      await view.settled();
      const expected = NOTE.split("\r\n")
        .with(22, "![[圖片.png]]  字")
        .with(23, "看 字![[不在.png]] 和 ![[圖片.png|300]] ![[圖片.png|120x80]]")
        .join("\r\n");
      expect(view.text()).toBe(expected);
    },
  );

  test.runIf(inChromium)("a cancelled composition leaves it as it was", async () => {
    const view = mount(NOTE);
    await placeCaret(view, 13, 8);
    await compose("ㄓ");
    await compose("");
    await view.settled();
    expect(view.text()).toBe(NOTE);
  });
});

describe("a code block's copy button", () => {
  test("is never part of the selection the browser draws or reads", () => {
    const view = mount("前\n```\ncode\n```\n後");
    const button = view.element.querySelector(".kushi-code-copy") ?? panic("no copy button");
    expect(getComputedStyle(button).userSelect).toBe("none");
    const first = lineAt(view, 0).firstChild ?? panic("no text");
    const last = lineAt(view, 4).firstChild ?? panic("no text");
    document.getSelection()?.setBaseAndExtent(first, 0, last, 1);
    expect(document.getSelection()?.toString()).not.toContain("複製");
  });
});
