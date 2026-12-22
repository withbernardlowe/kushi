import { afterEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import { checkConsistency, formatMismatches, type Mismatch, snapshotOf } from "./snapshot.ts";
import { caret } from "@kushi/core/editor/core/index.ts";
import { mountEditor } from "./editor.ts";
import { commit, compose } from "./performance-testing.ts";
import { fakeVault, inChromium, lineAt, mountForTest, placeCaret, unmountAll } from "./testing.ts";

afterEach(unmountAll);

describe("snapshotOf", () => {
  test("reads a heading's text, kind and spans from the screen", () => {
    const view = mountForTest("## 標題");
    expect(snapshotOf(view).lines).toEqual([
      {
        text: "## 標題",
        kind: { kind: "heading", level: 2 },
        // The caret is at the start of the heading.
        showsSource: true,
        spans: [
          { from: 0, to: 3, role: "heading-mark", styles: [] },
          { from: 3, to: 5, role: "text", styles: [] },
        ],
        links: [],
        inlineMarks: [],
        embeds: [],
      },
    ]);
  });

  const linesOf = (text: string) => snapshotOf(mountForTest(text)).lines;
  const plain = (from: number, to: number) => ({ from, to, role: "text", styles: [] });

  test("reads list items, tasks and quotes with their level and marks", () => {
    expect(linesOf("- 一\n  - [x] 二\n> 三").map(({ kind, spans }) => ({ kind, spans }))).toEqual([
      {
        kind: { kind: "list-item", level: 1 },
        spans: [
          { from: 0, to: 1, role: "bullet-mark", styles: [] },
          { from: 1, to: 2, role: "hanging-space", styles: [] },
          plain(2, 3),
        ],
      },
      {
        kind: { kind: "task", level: 2, taskState: "done" },
        spans: [
          { from: 0, to: 7, role: "task-mark", styles: [] },
          { from: 7, to: 8, role: "hanging-space", styles: [] },
          plain(8, 9),
        ],
      },
      {
        kind: { kind: "quote", quoteDepth: 1 },
        spans: [
          { from: 0, to: 1, role: "line-mark", styles: [] },
          { from: 1, to: 2, role: "hanging-space", styles: [] },
          plain(2, 3),
        ],
      },
    ]);
  });

  test("reads a code block's and the frontmatter's parts", () => {
    const lines = linesOf("---\ntitle: 筆記\n---\n```js\nlet a\n```");
    expect(lines.map(({ kind }) => kind)).toEqual([
      { kind: "frontmatter", part: "open" },
      { kind: "frontmatter", part: "content" },
      { kind: "frontmatter", part: "close" },
      { kind: "code-block", part: "open" },
      { kind: "code-block", part: "content" },
      { kind: "code-block", part: "close" },
    ]);
    expect(lines[1]?.spans).toEqual([{ from: 0, to: 5, role: "mark", styles: [] }, plain(5, 9)]);
    expect(lines[4]?.spans).toEqual([plain(0, 5)]);
  });

  test("reads a paragraph's link and bold text", () => {
    const [line] = linesOf("看 **粗** 和 [連結](https://a.b)");
    expect(line?.kind).toEqual({ kind: "body" });
    expect(line?.spans).toEqual([
      plain(0, 2),
      { from: 2, to: 4, role: "inline-mark", styles: ["strong"] },
      { from: 4, to: 5, role: "text", styles: ["strong"] },
      { from: 5, to: 7, role: "inline-mark", styles: ["strong"] },
      plain(7, 10),
      { from: 10, to: 11, role: "link-mark", styles: ["link"] },
      { from: 11, to: 13, role: "text", styles: ["link"] },
      { from: 13, to: 27, role: "link-mark", styles: ["link"] },
    ]);
  });

  test("reads how many images a line embeds, and their paths", () => {
    const [line] = linesOf("![[貓.png]] ![[狗.png]]");
    expect(line?.kind).toEqual({ kind: "body", embedOnly: true });
    expect(line?.embeds).toEqual(["貓.png", "狗.png"]);
  });
});

describe("snapshotOf, as the caret moves", () => {
  test("reads the selection in lines and columns, and none when it is outside the editor", async () => {
    const view = mountForTest("一二三\n四五");
    await placeCaret(view, 0, 1);
    await userEvent.keyboard("{ArrowDown}");
    await view.settled();
    expect(snapshotOf(view).selection).toEqual(caret(1, 1));
    const outside = document.createElement("input");
    document.body.append(outside);
    outside.focus();
    await view.settled();
    expect(snapshotOf(view).selection).toBeUndefined();
  });

  test("reads which lines show their source and which links are expanded", async () => {
    const view = mountForTest("# 標題\n看[連結](https://a.b)");
    await placeCaret(view, 0, 1);
    await view.settled();
    const before = snapshotOf(view).lines;
    expect(before.map(({ showsSource, links }) => ({ showsSource, links }))).toEqual([
      { showsSource: true, links: [] },
      { showsSource: false, links: [{ from: 1, to: 18, expanded: false }] },
    ]);
    await placeCaret(view, 1, 3);
    await view.settled();
    const after = snapshotOf(view).lines;
    expect(after.map(({ showsSource, links }) => ({ showsSource, links }))).toEqual([
      { showsSource: false, links: [] },
      { showsSource: false, links: [{ from: 1, to: 18, expanded: true }] },
    ]);
  });
});

test.runIf(inChromium)("snapshotOf reads whether a composition is in progress", async () => {
  const view = mountForTest("一");
  await placeCaret(view, 0, 1);
  expect(snapshotOf(view).composing).toBe(false);
  await compose("ㄋㄧˇ");
  await expect.poll(() => snapshotOf(view).composing).toBe(true);
  await commit("你");
  await view.settled();
  expect(snapshotOf(view).composing).toBe(false);
  expect(view.text()).toBe("一你");
});

test("snapshotOf reads the link suggestions: open or not, the candidates, the chosen one", async () => {
  const vault = fakeVault({ "散步.md": "gone", "散文/散步.md": "gone", "想法.md": "gone" });
  const view = mountForTest("", { linkFiles: vault.linkFiles });
  expect(snapshotOf(view).linkSuggestions).toEqual({ open: false });
  // userEvent writes a literal `[` as `[[`.
  await userEvent.keyboard("[[[[散");
  await expect
    .poll(() => snapshotOf(view).linkSuggestions)
    .toEqual({
      open: true,
      candidates: [
        { name: "散步", folder: "散文" },
        { name: "散步", folder: "/" },
      ],
      chosen: 0,
    });
  await userEvent.keyboard("{ArrowDown}");
  await view.settled();
  expect(snapshotOf(view).linkSuggestions).toMatchObject({ open: true, chosen: 1 });
  await userEvent.keyboard("{Escape}");
  await view.settled();
  expect(snapshotOf(view).linkSuggestions).toEqual({ open: false });
});

const NOTE = "# 標題\n\n看 **粗** 字\n- 項目";

/** The first text node in `element`. */
const firstText = (element: Element): Text => {
  const node = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
  return node instanceof Text ? node : panic("no text in the element");
};

describe("checkConsistency", () => {
  test("finds nothing when the screen agrees with the model", () => {
    expect(checkConsistency(mountForTest(NOTE))).toEqual([]);
  });

  test.each(["# 標題\n\n內文", "[連結](https://example.com)\n\n內文", "**粗**\n\n內文"])(
    "finds nothing on an editor never focused, which shows no source and nothing expanded yet: %j",
    (text) => {
      const host = document.body.appendChild(document.createElement("div"));
      const view = mountEditor(host, text);
      try {
        const [first] = snapshotOf(view).lines;
        expect(first?.showsSource).toBe(false);
        expect(first?.links.some((link) => link.expanded)).toBe(false);
        expect(first?.inlineMarks.some((mark) => mark.expanded)).toBe(false);
        expect(checkConsistency(view)).toEqual([]);
      } finally {
        view.destroy();
      }
    },
  );

  test("reports a line whose text differs", async () => {
    const view = mountForTest(NOTE);
    firstText(lineAt(view, 3)).data = "*";
    expect(checkConsistency(view)).toEqual([
      { line: 3, item: "text", expected: "- 項目", actual: "* 項目" },
    ]);
    // The screen was broken on purpose; the end-of-test check sees it too.
    await expect(unmountAll()).rejects.toThrow("disagrees with its model");
  });

  test("reports an extra line where it is", async () => {
    const view = mountForTest(NOTE);
    lineAt(view, 1).after(lineAt(view, 3).cloneNode(true));
    expect(checkConsistency(view)).toEqual([
      { line: 2, item: "line-count", expected: 4, actual: 5 },
    ]);
    // The screen was broken on purpose; the end-of-test check sees it too.
    await expect(unmountAll()).rejects.toThrow("disagrees with its model");
  });

  test("reports a missing line where it is", async () => {
    const view = mountForTest(NOTE);
    lineAt(view, 2).remove();
    expect(checkConsistency(view)).toEqual([
      { line: 2, item: "line-count", expected: 4, actual: 3 },
    ]);
    // The screen was broken on purpose; the end-of-test check sees it too.
    await expect(unmountAll()).rejects.toThrow("disagrees with its model");
  });

  test("reports a span drawn as the wrong role", async () => {
    const view = mountForTest(NOTE);
    const mark = lineAt(view, 2).querySelector(".kushi-inline-mark") ?? panic("no mark");
    mark.classList.remove("kushi-inline-mark");
    const [mismatch, ...others] = checkConsistency(view);
    // Nor is it found among the line's inline marks.
    expect(others).toMatchObject([{ line: 2, item: "inlineMarks" }]);
    expect(mismatch).toMatchObject({ line: 2, item: "spans" });
    expect(mismatch?.expected).toContainEqual({
      from: 2,
      to: 4,
      role: "inline-mark",
      styles: ["strong"],
    });
    expect(mismatch?.actual).toContainEqual({ from: 2, to: 5, role: "text", styles: ["strong"] });
    // The screen was broken on purpose; the end-of-test check sees it too.
    await expect(unmountAll()).rejects.toThrow("disagrees with its model");
  });

  test("reports a line drawn as the wrong kind", async () => {
    const view = mountForTest(NOTE);
    lineAt(view, 0).dataset["level"] = "3";
    expect(checkConsistency(view)).toEqual([
      {
        line: 0,
        item: "kind",
        expected: { kind: "heading", level: 1 },
        actual: { kind: "heading", level: 3 },
      },
    ]);
    // The screen was broken on purpose; the end-of-test check sees it too.
    await expect(unmountAll()).rejects.toThrow("disagrees with its model");
  });

  test.each([
    { attribute: "kind", value: "mystery", drawn: { kind: "mystery", level: "1" } },
    { attribute: "level", value: "一", drawn: { kind: "heading", level: "一" } },
    { attribute: "part", value: "middle", drawn: { kind: "heading", level: "1", part: "middle" } },
  ])(
    "reports a line drawn with a $attribute it does not know, as it was drawn",
    async ({ attribute, value, drawn }) => {
      const view = mountForTest(NOTE);
      lineAt(view, 0).dataset[attribute] = value;
      expect(checkConsistency(view)).toEqual([
        {
          line: 0,
          item: "kind",
          expected: { kind: "heading", level: 1 },
          actual: { kind: "unrecognized", drawn },
        },
      ]);
      await expect(unmountAll()).rejects.toThrow("disagrees with its model");
    },
  );

  test("reports a DOM selection that is not the model's", async () => {
    const view = mountForTest(NOTE);
    await placeCaret(view, 2, 1);
    const text = firstText(lineAt(view, 3));
    document.getSelection()?.collapse(text, 1);
    // Before the browser tells the editor of the move.
    expect(checkConsistency(view)).toEqual([
      { item: "selection", expected: caret(2, 1), actual: caret(3, 1) },
    ]);
  });

  test("reports a line that should show its source and does not", async () => {
    const view = mountForTest(NOTE);
    await placeCaret(view, 0, 1);
    lineAt(view, 0).removeAttribute("data-show-source");
    expect(checkConsistency(view)).toEqual([
      { line: 0, item: "showsSource", expected: true, actual: false },
    ]);
    // The screen was broken on purpose; the end-of-test check sees it too.
    await expect(unmountAll()).rejects.toThrow("disagrees with its model");
  });

  test("reports a link expanded that the selection does not touch", async () => {
    const view = mountForTest("看[連結](https://a.b)\n二");
    await placeCaret(view, 1, 1);
    lineAt(view, 0).querySelector(".kushi-link")?.setAttribute("data-expanded", "");
    expect(checkConsistency(view)).toEqual([
      {
        line: 0,
        item: "links",
        expected: [{ from: 1, to: 18, expanded: false }],
        actual: [{ from: 1, to: 18, expanded: true }],
      },
    ]);
    // The screen was broken on purpose; the end-of-test check sees it too.
    await expect(unmountAll()).rejects.toThrow("disagrees with its model");
  });

  test("reports an inline mark collapsed that the selection touches", async () => {
    const view = mountForTest("看**粗**\n二");
    await placeCaret(view, 0, 1);
    lineAt(view, 0).querySelector(".kushi-inline-mark")?.removeAttribute("data-expanded");
    expect(checkConsistency(view)).toEqual([
      {
        line: 0,
        item: "inlineMarks",
        expected: [
          { from: 1, to: 6, expanded: true },
          { from: 1, to: 6, expanded: true },
        ],
        actual: [
          { from: 1, to: 6, expanded: false },
          { from: 1, to: 6, expanded: true },
        ],
      },
    ]);
    // The screen was broken on purpose; the end-of-test check sees it too.
    await expect(unmountAll()).rejects.toThrow("disagrees with its model");
  });

  test("checks a line with an inline mark expanded on screen whatever lines are given", async () => {
    const view = mountForTest("看**粗**\n二\n三");
    await placeCaret(view, 1, 1);
    lineAt(view, 0).querySelector(".kushi-inline-mark")?.setAttribute("data-expanded", "");
    expect(checkConsistency(view, { lines: [2] })).toMatchObject([
      { line: 0, item: "inlineMarks" },
    ]);
    // The screen was broken on purpose; the end-of-test check sees it too.
    await expect(unmountAll()).rejects.toThrow("disagrees with its model");
  });

  test("checks a line showing its source on screen whatever lines are given", async () => {
    const view = mountForTest(NOTE);
    await placeCaret(view, 2, 1);
    lineAt(view, 0).setAttribute("data-show-source", "");
    expect(checkConsistency(view, { lines: [1] })).toEqual([
      { line: 0, item: "showsSource", expected: false, actual: true },
    ]);
    // The screen was broken on purpose; the end-of-test check sees it too.
    await expect(unmountAll()).rejects.toThrow("disagrees with its model");
  });

  test.runIf(inChromium)("does not compare the selection during a composition", async () => {
    const view = mountForTest("一\n二");
    await placeCaret(view, 0, 1);
    await compose("ㄋㄧˇ");
    await expect.poll(() => view.composing()).toBe(true);
    expect(checkConsistency(view).map(({ item }) => item)).not.toContain("selection");
    await commit("你");
    await view.settled();
    expect(checkConsistency(view)).toEqual([]);
  });

  test("checks only the given lines, and the lines the selection shapes, when asked to", async () => {
    const view = mountForTest(NOTE);
    await placeCaret(view, 2, 1);
    firstText(lineAt(view, 3)).data = "*";
    lineAt(view, 0).dataset["level"] = "3";
    expect(checkConsistency(view, { lines: [1] })).toEqual([]);
    // The line the caret is on is checked whatever lines are given.
    lineAt(view, 2).dataset["kind"] = "quote";
    expect(checkConsistency(view, { lines: [1] })).toMatchObject([{ line: 2, item: "kind" }]);
    expect(checkConsistency(view, { lines: [3] })).toMatchObject([
      { line: 2, item: "kind" },
      { line: 3, item: "text" },
    ]);
    // The screen was broken on purpose; the end-of-test check sees it too.
    await expect(unmountAll()).rejects.toThrow("disagrees with its model");
  });
});

describe("formatMismatches", () => {
  const mismatch = (line: number): Mismatch => ({ line, item: "text", expected: "a", actual: "b" });

  test("lists each mismatch with its line, item, expected and actual value", () => {
    expect(formatMismatches([mismatch(3)])).toBe(
      'The editor\'s screen disagrees with its model in 1 place:\n- line 3: text: expected "a", actual "b"',
    );
  });

  test("lists only the first five, and counts the rest", () => {
    const message = formatMismatches([0, 1, 2, 3, 4, 5, 6].map(mismatch));
    expect(message.split("\n")).toEqual([
      "The editor's screen disagrees with its model in 7 places:",
      ...[0, 1, 2, 3, 4].map((line) => `- line ${line}: text: expected "a", actual "b"`),
      "… and 2 more (7 in all).",
    ]);
  });
});

describe("unmountAll", () => {
  test("fails when an editor's screen disagrees with its model", async () => {
    const view = mountForTest(NOTE);
    firstText(lineAt(view, 3)).data = "*";
    await expect(unmountAll()).rejects.toThrow(/line 3: text: expected "- 項目", actual "\* 項目"/);
    expect(document.body.children).toHaveLength(0);
  });

  test.runIf(inChromium)(
    "passes an editor left composing: the browser owns the composing line until it ends",
    async () => {
      const view = mountForTest("上\n\n下");
      await placeCaret(view, 1, 0);
      await compose("ㄓ");
      expect(view.composing()).toBe(true);
      expect(snapshotOf(view).lines[1]?.text).toBe("ㄓ");
      await expect(unmountAll()).resolves.toBeUndefined();
    },
  );
});
