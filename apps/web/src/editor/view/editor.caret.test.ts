import { afterEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { panic } from "@kushi/core/lib/result/index.ts";
import { caret } from "@kushi/core/editor/core/index.ts";
import { CARET_CLASS } from "./caret.ts";
import { mountForTest, placeCaret, unmountAll } from "./testing.ts";

afterEach(unmountAll);

/** Where the caret is drawn: its left edge, vertical centre and height. */
const drawnCaret = () => {
  const drawn = document.querySelector<HTMLElement>(`.${CARET_CLASS}`) ?? panic("no caret drawn");
  expect(drawn.hidden).toBe(false);
  const { left, top, height } = drawn.getBoundingClientRect();
  return { left, centre: top + height / 2, height };
};

type DrawnCaret = ReturnType<typeof drawnCaret>;

/** The most `a` and `b` differ by, in pixels, in place or height. */
const difference = (a: DrawnCaret, b: DrawnCaret): number =>
  Math.max(Math.abs(a.left - b.left), Math.abs(a.centre - b.centre), Math.abs(a.height - b.height));

/** Browsers round a text's box, and not all the same way. */
const ROUNDING = 1;

describe("the drawn caret on a line with no text yet", () => {
  test("after Enter at the end of a list item, it is where the text will start", async () => {
    const view = mountForTest("- abc");
    await placeCaret(view, 0, 5);
    await userEvent.keyboard("{Enter}");
    await view.settled();
    expect(view.state().selection).toEqual(caret(1, 2));
    const empty = drawnCaret();
    await userEvent.keyboard("x");
    await placeCaret(view, 1, 2);
    expect(difference(empty, drawnCaret())).toBeLessThanOrEqual(ROUNDING);
  });

  test.each([
    { name: "an unordered item", text: "- ", line: 0 },
    { name: "a nested item", text: "- a\n  - ", line: 1 },
    { name: "an ordered item", text: "1. ", line: 0 },
    { name: "a task", text: "- [ ] ", line: 0 },
    { name: "a quote", text: "> ", line: 0 },
    { name: "a nested quote", text: "> > ", line: 0 },
    { name: "a list in a quote", text: "> - ", line: 0 },
    { name: "an H1", text: "# ", line: 0 },
    { name: "an H2", text: "## ", line: 0 },
    { name: "an H3", text: "### ", line: 0 },
    { name: "a code block", text: "```\n\n```", line: 1 },
    { name: "frontmatter", text: "---\na: b\n\n---", line: 2 },
  ])("in $name, it does not move or resize when text is typed", async ({ text, line }) => {
    const view = mountForTest(text);
    const column = text.split("\n")[line]?.length ?? panic(`no line ${line}`);
    await placeCaret(view, line, column);
    const empty = drawnCaret();
    await userEvent.keyboard("x");
    await placeCaret(view, line, column);
    expect(difference(empty, drawnCaret())).toBeLessThanOrEqual(ROUNDING);
  });
});
