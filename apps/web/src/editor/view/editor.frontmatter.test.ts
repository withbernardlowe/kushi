import { afterEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import { snapshotOf } from "./snapshot.ts";
import {
  lineAt,
  measureLayout,
  mountForTest as mount,
  placeCaret,
  unmountAll,
  whileRunning,
} from "./testing.ts";

afterEach(unmountAll);

const NOTE = [
  "---",
  "title: 筆記",
  "tags:",
  "  - 日記",
  "# 不是標題",
  "---",
  "正文",
  "---",
  "後面",
].join("\n");

const FAINT = "rgb(170, 168, 165)";
const META = "rgb(146, 144, 141)";

const kinds = (view: ReturnType<typeof mount>) =>
  snapshotOf(view).lines.map(({ kind }) => kind.kind);

describe("frontmatter", () => {
  test("its lines are font-mono and ink-meta; the --- lines and property names are ink-faint", () => {
    const view = mount(NOTE);
    expect(kinds(view)).toEqual([
      "frontmatter",
      "frontmatter",
      "frontmatter",
      "frontmatter",
      "frontmatter",
      "frontmatter",
      "body",
      "divider",
      "body",
    ]);
    for (const line of [0, 1, 2, 3, 4, 5]) {
      const style = getComputedStyle(lineAt(view, line));
      expect(style.fontFamily).toBe("monospace");
      expect(style.color).toBe(META);
    }
    for (const [line, text] of [
      [0, "---"],
      [1, "title"],
      [2, "tags"],
      [5, "---"],
    ] as const) {
      const mark = lineAt(view, line).querySelector(".kushi-mark") ?? panic(`no mark at ${line}`);
      expect(mark.textContent).toBe(text);
      expect(getComputedStyle(mark).color).toBe(FAINT);
    }
    const lines = snapshotOf(view).lines;
    expect(lines[3]?.spans.map(({ role }) => role)).not.toContain("mark");
    expect(lines[4]?.spans).toEqual([{ from: 0, to: 6, role: "text", styles: [] }]);
    expect(getComputedStyle(lineAt(view, 6)).fontFamily).toBe("sans-serif");
    expect(lines.map(({ text }) => text)).toEqual(NOTE.split("\n"));
  });

  test("a --- first line alone leaves the note below as it is (ADR 0005)", async () => {
    const view = mount("\n# 標題\n正文");
    await placeCaret(view, 0, 0);
    await userEvent.keyboard("---");
    await view.settled();
    expect(view.text()).toBe("---\n# 標題\n正文");
    expect(kinds(view)).toEqual(["divider", "heading", "body"]);
  });

  test("typing the closing --- redraws the lines it encloses and no others; deleting it undoes that", async () => {
    const view = mount("---\ntitle: x\n# 標題\n\n後");
    const after = lineAt(view, 4);
    await placeCaret(view, 3, 0);
    await userEvent.keyboard("---");
    await view.settled();
    expect(view.text()).toBe("---\ntitle: x\n# 標題\n---\n後");
    expect(kinds(view)).toEqual([
      "frontmatter",
      "frontmatter",
      "frontmatter",
      "frontmatter",
      "body",
    ]);
    expect(lineAt(view, 4)).toBe(after);

    await userEvent.keyboard("{Backspace}");
    await view.settled();
    expect(kinds(view)).toEqual(["divider", "body", "heading", "body", "body"]);
    expect(lineAt(view, 4)).toBe(after);
  });

  test("deleting the opening --- turns the block back into the note it was", async () => {
    const view = mount("---\n# a\n---\n正文");
    await placeCaret(view, 0, 3);
    await userEvent.keyboard("{Backspace}");
    await view.settled();
    expect(kinds(view)).toEqual(["body", "heading", "divider", "body"]);
  });

  test("moving the caret through frontmatter moves nothing", async ({ signal }) => {
    const view = mount(NOTE);
    await placeCaret(view, 8, 0);
    await document.fonts.ready;
    const before = measureLayout(view.element);
    for (const [line, text] of NOTE.split("\n").entries()) {
      for (const column of whileRunning(signal, text.length + 1)) {
        await placeCaret(view, line, column);
        expect(measureLayout(view.element), `at ${line}:${column}`).toEqual(before);
      }
    }
  });
});
