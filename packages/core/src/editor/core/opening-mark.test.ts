import { describe, expect, test } from "vitest";
import { lineText, parseNoteText } from "./note-text.ts";
import { caret, type Selection } from "./selection.ts";
import {
  openingMarkLineStart,
  openingMarkEnd,
  linesShowingSource,
  stepInHangingText,
} from "./opening-mark.ts";

const range = (anchor: [number, number], focus: [number, number]): Selection => ({
  anchor: { line: anchor[0], column: anchor[1] },
  focus: { line: focus[0], column: focus[1] },
});

describe("stepInHangingText", () => {
  const note = parseNoteText("# 在咖啡店\n正文\n## 標題\n###### 六");
  const step = (line: number, column: number, direction: "backward" | "forward") =>
    stepInHangingText(note, { line, column }, direction);

  test("stops at every column of the mark, backward and forward", () => {
    expect(step(0, 2, "backward")).toEqual({ line: 0, column: 1 });
    expect(step(0, 1, "backward")).toEqual({ line: 0, column: 0 });
    expect(step(0, 0, "forward")).toEqual({ line: 0, column: 1 });
    expect(step(0, 1, "forward")).toEqual({ line: 0, column: 2 });
    expect(step(2, 3, "backward")).toEqual({ line: 2, column: 2 });
    expect(step(3, 6, "forward")).toEqual({ line: 3, column: 7 });
  });

  test("forward from the end of a line, enters the next heading at column 0", () => {
    expect(step(1, 2, "forward")).toEqual({ line: 2, column: 0 });
    expect(step(2, 5, "forward")).toEqual({ line: 3, column: 0 });
  });

  test("leaves moves outside the mark to the browser", () => {
    expect(step(0, 0, "backward")).toBeUndefined();
    expect(step(0, 2, "forward")).toBeUndefined();
    expect(step(0, 3, "backward")).toBeUndefined();
    expect(step(0, 6, "forward")).toBeUndefined();
    expect(step(1, 1, "backward")).toBeUndefined();
    expect(step(1, 1, "forward")).toBeUndefined();
    expect(step(3, 8, "forward")).toBeUndefined();
    const plain = parseNoteText("#標題\n正文");
    expect(stepInHangingText(plain, { line: 0, column: 1 }, "backward")).toBeUndefined();
    expect(stepInHangingText(plain, { line: 0, column: 3 }, "forward")).toBeUndefined();
  });
});

/** Where Home moves the caret from `column` on the one-line note `text`. */
const lineStart = (text: string, column: number) =>
  openingMarkLineStart(parseNoteText(text), { line: 0, column });

describe("openingMarkLineStart", () => {
  test("from the heading text, goes to the start of the text", () => {
    expect(lineStart("# 在咖啡店", 4)).toBe(2);
    expect(lineStart("## 標題", 5)).toBe(3);
  });

  test("from the start of the text or inside the mark, goes to column 0", () => {
    expect(lineStart("# 在咖啡店", 2)).toBe(0);
    expect(lineStart("# 在咖啡店", 1)).toBe(0);
    expect(lineStart("# 在咖啡店", 0)).toBe(0);
  });

  test("is undefined on a line that is not a heading", () => {
    expect(lineStart("正文", 2)).toBeUndefined();
    expect(lineStart("#標題", 2)).toBeUndefined();
  });

  test("is undefined on a # line inside a code block", () => {
    expect(openingMarkLineStart(parseNoteText("```\n# x\n```"), { line: 1, column: 3 })).toBe(
      undefined,
    );
  });
});

describe("linesShowingSource", () => {
  const note = parseNoteText("# 一二\n正文\n## 三四\n### 五");

  test("a caret in or right after a mark shows that heading's source", () => {
    expect(linesShowingSource(note, caret(0, 0))).toEqual([0]);
    expect(linesShowingSource(note, caret(0, 2))).toEqual([0]);
    expect(linesShowingSource(note, caret(0, 3))).toEqual([]);
    expect(linesShowingSource(note, caret(1, 0))).toEqual([]);
  });

  test("a selection over any part of a mark shows that heading's source", () => {
    expect(linesShowingSource(note, range([0, 3], [0, 1]))).toEqual([0]);
    expect(linesShowingSource(note, range([0, 1], [0, 3]))).toEqual([0]);
    expect(linesShowingSource(note, range([1, 1], [2, 1]))).toEqual([2]);
  });

  test("a selection over heading text only keeps the level marker", () => {
    expect(linesShowingSource(note, range([2, 3], [2, 5]))).toEqual([]);
    expect(linesShowingSource(note, range([0, 3], [1, 2]))).toEqual([]);
  });

  test("a selection across many lines shows every heading whose mark it covers", () => {
    expect(linesShowingSource(note, range([0, 3], [3, 1]))).toEqual([2, 3]);
    expect(linesShowingSource(note, range([3, 5], [0, 0]))).toEqual([0, 2, 3]);
    expect(linesShowingSource(note, range([0, 3], [2, 3]))).toEqual([2]);
    expect(linesShowingSource(note, range([2, 3], [3, 4]))).toEqual([3]);
  });

  test("a selection that only ends at a mark shows it only when the caret is there", () => {
    expect(linesShowingSource(note, range([0, 3], [3, 0]))).toEqual([2, 3]);
    expect(linesShowingSource(note, range([3, 4], [3, 5]))).toEqual([]);
  });
});

describe("a # line inside a code block", () => {
  const note = parseNoteText("正文\n```sh\n# comment\n```");

  test("is not a heading: the browser moves the caret through it", () => {
    expect(openingMarkEnd(note, 2)).toBeUndefined();
    expect(stepInHangingText(note, { line: 2, column: 1 }, "forward")).toBeUndefined();
    expect(stepInHangingText(note, { line: 1, column: 5 }, "forward")).toBeUndefined();
  });

  test("never shows heading source", () => {
    expect(linesShowingSource(note, caret(2, 0))).toEqual([]);
    expect(linesShowingSource(note, range([0, 0], [3, 3]))).toEqual([]);
  });

  test("outside a block, the same line is a heading", () => {
    expect(openingMarkEnd(parseNoteText("# comment"), 0)).toBe(2);
  });
});

describe("a task's opening mark", () => {
  const note = parseNoteText("正文\n- [ ] 任務\n  - [x] 二\n```\n- [ ] 程式碼\n```");

  test("is its indent, marker, box and the spaces after it", () => {
    expect(openingMarkEnd(note, 1)).toBe(6);
    expect(openingMarkEnd(note, 2)).toBe(8);
    expect(openingMarkEnd(note, 4)).toBeUndefined();
  });

  test("the caret stops at every column of it, and enters it at column 0 from the line above", () => {
    expect(stepInHangingText(note, { line: 1, column: 6 }, "backward")).toEqual({
      line: 1,
      column: 5,
    });
    expect(stepInHangingText(note, { line: 0, column: 2 }, "forward")).toEqual({
      line: 1,
      column: 0,
    });
    expect(lineStart("- [ ] 任務", 8)).toBe(6);
    expect(lineStart("- [ ] 任務", 6)).toBe(0);
  });

  test("in a quote, it starts at the line start and ends after the box", () => {
    expect(openingMarkEnd(parseNoteText("> - [ ] 引用"), 0)).toBe(8);
  });

  test("shows its source with the caret in it or a selection over it", () => {
    expect(linesShowingSource(note, caret(1, 0))).toEqual([1]);
    expect(linesShowingSource(note, caret(1, 6))).toEqual([1]);
    expect(linesShowingSource(note, caret(1, 7))).toEqual([]);
    expect(linesShowingSource(note, range([0, 1], [2, 9]))).toEqual([1, 2]);
    expect(linesShowingSource(note, caret(4, 0))).toEqual([]);
  });
});

describe("an unordered list item's opening mark", () => {
  const note = parseNoteText("正文\n- 一\n  * 二\n+\t三\n1. 有序\n   續行\n```\n- 程式碼\n```");

  test("is its indent, marker and the spaces after it, for -, * and +", () => {
    expect(openingMarkEnd(note, 1)).toBe(2);
    expect(openingMarkEnd(note, 2)).toBe(4);
    expect(openingMarkEnd(note, 3)).toBe(2);
  });

  test("an ordered item, a continuation line and a list line in a code block have none", () => {
    expect(openingMarkEnd(note, 4)).toBeUndefined();
    expect(openingMarkEnd(note, 5)).toBeUndefined();
    expect(openingMarkEnd(note, 7)).toBeUndefined();
  });

  test("in a quote, it starts at the line start and ends after the marker's spaces", () => {
    expect(openingMarkEnd(parseNoteText("> - 引用"), 0)).toBe(4);
  });

  test("the caret stops at every column of it, and Home goes to the text, then the line start", () => {
    expect(stepInHangingText(note, { line: 2, column: 4 }, "backward")).toEqual({
      line: 2,
      column: 3,
    });
    expect(stepInHangingText(note, { line: 0, column: 2 }, "forward")).toEqual({
      line: 1,
      column: 0,
    });
    expect(lineStart("- 清單", 4)).toBe(2);
    expect(lineStart("- 清單", 2)).toBe(0);
  });

  test("shows its source with the caret in it or a selection over it", () => {
    expect(linesShowingSource(note, caret(1, 0))).toEqual([1]);
    expect(linesShowingSource(note, caret(1, 2))).toEqual([1]);
    expect(linesShowingSource(note, caret(1, 3))).toEqual([]);
    expect(linesShowingSource(note, range([1, 3], [2, 5]))).toEqual([2]);
    expect(linesShowingSource(note, caret(4, 0))).toEqual([]);
  });
});

describe("hanging text that is always drawn as written", () => {
  /** Where the arrow keys stop on line 1 of `text`, walking each way until the browser takes over. */
  const walk = (text: string) => {
    const note = parseNoteText(text);
    const stops: number[] = [];
    let at = stepInHangingText(note, { line: 0, column: lineText(note, 0).length }, "forward");
    while (at !== undefined) {
      stops.push(at.column);
      at = at.line === 1 ? stepInHangingText(note, at, "forward") : undefined;
    }
    const back: number[] = [];
    at = { line: 1, column: stops.at(-1) ?? 0 };
    while (at !== undefined) {
      back.push(at.column);
      at = stepInHangingText(note, at, "backward");
    }
    expect(back.toReversed()).toEqual(stops.length === 0 ? [0] : stops);
    return stops;
  };

  test("every column of a quote's >s and the spaces after them is one stop", () => {
    expect(walk("上\n> 字")).toEqual([0, 1, 2]);
    expect(walk("上\n>字")).toEqual([0, 1]);
    expect(walk("上\n> > 字")).toEqual([0, 1, 2, 3, 4]);
    expect(walk("上\n>")).toEqual([0, 1]);
  });

  test("every column of an ordered item's number and the space after it is one stop", () => {
    expect(walk("上\n1. 字")).toEqual([0, 1, 2, 3]);
    expect(walk("上\n> 1. 字")).toEqual([0, 1, 2, 3, 4, 5]);
  });

  test("every column of a continuation line's indent is one stop", () => {
    expect(walk("- 上\n  字")).toEqual([0, 1, 2]);
  });

  test("a line whose text does not hang is left to the browser", () => {
    expect(walk("上\n字")).toEqual([]);
    expect(walk("上\n")).toEqual([]);
    expect(walk("上\n---")).toEqual([]);
    expect(walk("```\n> 字\n```")).toEqual([]);
  });
});

describe("a # line inside frontmatter", () => {
  const note = parseNoteText("---\n# comment\n---\n# 標題");

  test("is not a heading: the browser moves the caret through it", () => {
    expect(openingMarkEnd(note, 1)).toBeUndefined();
    expect(stepInHangingText(note, { line: 1, column: 1 }, "forward")).toBeUndefined();
    expect(stepInHangingText(note, { line: 0, column: 3 }, "forward")).toBeUndefined();
  });

  test("never shows heading source", () => {
    expect(linesShowingSource(note, caret(1, 0))).toEqual([]);
    expect(linesShowingSource(note, range([0, 0], [2, 3]))).toEqual([]);
  });

  test("a heading after the frontmatter is still a heading", () => {
    expect(openingMarkEnd(note, 3)).toBe(2);
    expect(linesShowingSource(note, caret(3, 0))).toEqual([3]);
  });
});

describe("a line of embeds only", () => {
  const note = parseNoteText("正文\n![[a.png]]\n看 ![[b.png]]\n```\n![[c.png]]\n```");

  test("shows its source with the caret anywhere on it", () => {
    expect(linesShowingSource(note, caret(1, 0))).toEqual([1]);
    expect(linesShowingSource(note, caret(1, 5))).toEqual([1]);
    expect(linesShowingSource(note, caret(1, 10))).toEqual([1]);
    expect(linesShowingSource(note, caret(0, 2))).toEqual([]);
  });

  test("shows its source while a selection reaches onto it", () => {
    expect(linesShowingSource(note, range([0, 1], [1, 0]))).toEqual([1]);
    expect(linesShowingSource(note, range([2, 1], [1, 10]))).toEqual([1]);
  });

  test("among text, or in a code block, there is no source to show", () => {
    expect(linesShowingSource(note, caret(2, 0))).toEqual([]);
    expect(linesShowingSource(note, caret(4, 0))).toEqual([]);
  });

  test("of ![alt](destination) embeds shows its source with the caret on it", () => {
    const markdown = parseNoteText("正文\n![說明](a.png) ![](https://x.tw/b)");
    expect(linesShowingSource(markdown, caret(1, 0))).toEqual([1]);
    expect(linesShowingSource(markdown, caret(0, 0))).toEqual([]);
  });
});
