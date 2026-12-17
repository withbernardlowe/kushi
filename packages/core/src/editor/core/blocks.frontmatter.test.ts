import { describe, expect, test } from "vitest";
import { describeLine, describeNoteLine, parseNoteText, scanBlocks } from "./index.ts";

/** How to draw each line of the note `raw`, in order, with the note's blocks. */
const describeNote = (raw: string) => {
  const note = parseNoteText(raw);
  const blocks = scanBlocks(note);
  return note.lines.map(({ text }, index) => describeLine(text, undefined, blocks[index]));
};

/** Each line's kind, and its part of a block if it is in one. */
const kinds = (raw: string) =>
  describeNote(raw).map((line) =>
    line.kind === "code-block" || line.kind === "frontmatter"
      ? `${line.kind}-${line.part}`
      : line.kind,
  );

describe("frontmatter, found by scanning the whole note", () => {
  test("a --- first line closed by a later --- is frontmatter: its opening, content and closing", () => {
    expect(kinds("---\ntitle: 筆記\ntags: [a]\n---\n正文")).toEqual([
      "frontmatter-open",
      "frontmatter-content",
      "frontmatter-content",
      "frontmatter-close",
      "body",
    ]);
  });

  test("the --- lines are faint marks; in the content, a property's name is faint and the rest is text", () => {
    const [open, title, , close] = describeNote("---\ntitle: 筆記\n  - 項目\n---");
    expect(open).toEqual({
      kind: "frontmatter",
      part: "open",
      spans: [{ from: 0, to: 3, role: "mark", styles: [] }],
    });
    expect(title).toEqual({
      kind: "frontmatter",
      part: "content",
      spans: [
        { from: 0, to: 5, role: "mark", styles: [] },
        { from: 5, to: 9, role: "text", styles: [] },
      ],
    });
    expect(close).toEqual({
      kind: "frontmatter",
      part: "close",
      spans: [{ from: 0, to: 3, role: "mark", styles: [] }],
    });
  });

  test("property names: nested and in a sequence; a line with no name is all text", () => {
    const names = (line: string) =>
      describeNote(`---\n${line}\n---`)[1]?.spans.map((span) => [
        line.slice(span.from, span.to),
        span.role,
      ]);
    expect(names("  author: 我")).toEqual([
      ["  ", "text"],
      ["author", "mark"],
      [": 我", "text"],
    ]);
    expect(names("- name: a")).toEqual([
      ["- ", "text"],
      ["name", "mark"],
      [": a", "text"],
    ]);
    expect(names("tags:")).toEqual([
      ["tags", "mark"],
      [":", "text"],
    ]);
    expect(names("  - 項目")).toEqual([["  - 項目", "text"]]);
    expect(names("url: https://a.b")).toEqual([
      ["url", "mark"],
      [": https://a.b", "text"],
    ]);
    expect(names("https://a.b")).toEqual([["https://a.b", "text"]]);
    expect(names("# 註解: x")).toEqual([["# 註解: x", "text"]]);
  });

  test("its content is shown as written: no #, -, --- or ** is parsed inside", () => {
    expect(kinds("---\n# 不是標題\n- 不是清單\n***\n**x**\n...")).toEqual([
      "frontmatter-open",
      "frontmatter-content",
      "frontmatter-content",
      "frontmatter-content",
      "frontmatter-content",
      "frontmatter-close",
    ]);
    expect(describeNote("---\n**x** `y`\n---")[1]?.spans).toEqual([
      { from: 0, to: 9, role: "text", styles: [] },
    ]);
    expect(describeNote("---\n\n---")[1]).toEqual({
      kind: "frontmatter",
      part: "content",
      spans: [],
    });
  });

  test("only the note's first line opens it; a --- anywhere else is a divider", () => {
    expect(kinds("正文\n---\ntitle: x\n---")).toEqual(["body", "divider", "body", "divider"]);
    expect(kinds("\n---\ntitle: x\n---")).toEqual(["blank", "divider", "body", "divider"]);
    expect(kinds(" ---\ntitle: x\n---")).toEqual(["divider", "body", "divider"]);
    expect(kinds("----\ntitle: x\n---")).toEqual(["divider", "body", "divider"]);
  });

  test("it takes effect only once closed: a --- first line alone leaves the note as it is (ADR 0005)", () => {
    expect(kinds("---\n# 標題\n- 項目\n正文")).toEqual(["divider", "heading", "list-item", "body"]);
    expect(kinds("---")).toEqual(["divider"]);
  });

  test("it closes at the first --- or ... after the opening; the next --- is a divider", () => {
    expect(kinds("---\na: 1\n...\n---")).toEqual([
      "frontmatter-open",
      "frontmatter-content",
      "frontmatter-close",
      "divider",
    ]);
    expect(kinds("---\n---\n---")).toEqual(["frontmatter-open", "frontmatter-close", "divider"]);
    expect(kinds("---  \na: 1\n---\t")).toEqual([
      "frontmatter-open",
      "frontmatter-content",
      "frontmatter-close",
    ]);
  });

  test("a ``` inside it opens no code block; code blocks after it are found as usual", () => {
    expect(kinds("---\na: ```\n---\n```\nx\n```")).toEqual([
      "frontmatter-open",
      "frontmatter-content",
      "frontmatter-close",
      "code-block-open",
      "code-block-content",
      "code-block-close",
    ]);
    expect(kinds("---\n```\n---\n```")).toEqual([
      "frontmatter-open",
      "frontmatter-content",
      "frontmatter-close",
      "body",
    ]);
  });

  test("CRLF line endings do not change it", () => {
    expect(kinds("---\r\na: 1\r\n---\r\n")).toEqual([
      "frontmatter-open",
      "frontmatter-content",
      "frontmatter-close",
      "blank",
    ]);
  });

  test("its lines do not set the list indent unit: a body indented by fours nests one level per four", () => {
    const note = parseNoteText("---\ntags:\n  - a\n---\n- 一\n    - 二");
    expect(describeNoteLine(note, 5)).toMatchObject({ kind: "list-item", level: 2 });
  });
});
