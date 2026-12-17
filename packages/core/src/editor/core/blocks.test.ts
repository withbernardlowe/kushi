import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  codeBlockContent,
  describeLine,
  describeNoteLine,
  noteContextOf,
  parseNoteText,
  sameBlockLine,
  scanBlocks,
} from "./index.ts";

/** How to draw each line of the note `raw`, in order, with the note's blocks. */
const describeNote = (raw: string) => {
  const note = parseNoteText(raw);
  const blocks = scanBlocks(note);
  return note.lines.map(({ text }, index) => describeLine(text, undefined, blocks[index]));
};

/** Each line's kind, and its part of a block if it is in one. */
const kinds = (raw: string) =>
  describeNote(raw).map((line) => (line.kind === "code-block" ? `code-${line.part}` : line.kind));

describe("code blocks, found by scanning the whole note", () => {
  test("lines between two ``` lines are a code block: its opening, content and closing", () => {
    expect(kinds("正文\n```ts\nconst a = 1;\n\n```\n正文")).toEqual([
      "body",
      "code-open",
      "code-content",
      "code-content",
      "code-close",
      "body",
    ]);
  });

  test("the opening and closing lines are faint marks, language name included", () => {
    const [open, , close] = describeNote("```ts\nx\n```");
    expect(open).toEqual({
      kind: "code-block",
      part: "open",
      spans: [{ from: 0, to: 5, role: "mark", styles: [] }],
    });
    expect(close).toEqual({
      kind: "code-block",
      part: "close",
      spans: [{ from: 0, to: 3, role: "mark", styles: [] }],
    });
  });

  test("content is shown as written: no #, -, **, ` or [[ ]] is parsed inside", () => {
    const lines = describeNote(
      "```\n# 不是標題\n- 不是清單\n**不是粗體** `x`\n[[不是連結#標題|別名]]\n```",
    );
    const contents = ["# 不是標題", "- 不是清單", "**不是粗體** `x`", "[[不是連結#標題|別名]]"];
    for (const [index, text] of contents.entries()) {
      expect(lines[index + 1]).toEqual({
        kind: "code-block",
        part: "content",
        spans: [{ from: 0, to: text.length, role: "text", styles: [] }],
      });
    }
  });

  test("an empty content line is code, not a blank line between paragraphs", () => {
    expect(describeNote("```\n\n```")[1]).toEqual({
      kind: "code-block",
      part: "content",
      spans: [],
    });
    expect(describeNote("```\n  \n```")[1]?.kind).toBe("code-block");
  });

  test("a block takes effect only once closed: an opening alone leaves the note as it is (ADR 0005)", () => {
    expect(kinds("```\n# 標題\n正文")).toEqual(["body", "heading", "body"]);
    expect(kinds("~~~~\n正文\n~~~")).toEqual(["body", "body", "body"]);
  });

  test("closing, as in CommonMark: the same character, at least as many, nothing after but spaces", () => {
    expect(kinds("~~~\nx\n~~~")).toEqual(["code-open", "code-content", "code-close"]);
    expect(kinds("````\n```\n`````  ")).toEqual(["code-open", "code-content", "code-close"]);
    expect(kinds("```\n~~~\n```")).toEqual(["code-open", "code-content", "code-close"]);
    expect(kinds("```\n``` x\n```")).toEqual(["code-open", "code-content", "code-close"]);
    expect(kinds("   ```\nx\n   ```")).toEqual(["code-open", "code-content", "code-close"]);
    expect(kinds("    ```\nx\n```").filter((kind) => kind.startsWith("code"))).toEqual([]);
    expect(kinds("``\nx\n``")).toEqual(["body", "body", "body"]);
  });

  test("a backtick opening cannot have a backtick in its info; a tilde one can", () => {
    expect(kinds("``` a`b\nx\n```")).toEqual(["body", "body", "body"]);
    expect(kinds("~~~ a`b\nx\n~~~")).toEqual(["code-open", "code-content", "code-close"]);
  });

  test("an unclosed opening does not stop a later block from closing", () => {
    expect(kinds("~~~\n正文\n```\nx\n```")).toEqual([
      "body",
      "body",
      "code-open",
      "code-content",
      "code-close",
    ]);
    expect(kinds("````\n```\nx\n```")).toEqual(["body", "code-open", "code-content", "code-close"]);
  });

  test("blocks follow one another; a closing line never opens the next block", () => {
    expect(kinds("```\na\n```\n```\nb\n```")).toEqual([
      "code-open",
      "code-content",
      "code-close",
      "code-open",
      "code-content",
      "code-close",
    ]);
    expect(kinds("```\na\n```\nb\n```")).toEqual([
      "code-open",
      "code-content",
      "code-close",
      "body",
      "body",
    ]);
  });

  test("CRLF line endings do not change the blocks", () => {
    expect(kinds("```\r\nx\r\n```\r\n")).toEqual([
      "code-open",
      "code-content",
      "code-close",
      "blank",
    ]);
  });

  test("a block's content is the raw text between its ``` lines, with the note's line endings", () => {
    const note = parseNoteText("正文\r\n```ts\r\nconst a = 1;\r\n\r\nb\r\n```\r\n");
    expect(codeBlockContent(note, 1)).toBe("const a = 1;\r\n\r\nb");
    expect(codeBlockContent(parseNoteText("```\n```"), 0)).toBe("");
  });

  test("its lines do not set the list indent unit: a list in code leaves the note's levels alone", () => {
    const note = parseNoteText("```\n- a\n  - b\n```\n- 一\n    - 二");
    expect(describeNoteLine(note, 5)).toMatchObject({ kind: "list-item", level: 2 });
  });

  const line = fc
    .array(
      fc.constantFrom(
        "```",
        "~~~",
        "`",
        "~",
        "---",
        "...",
        ": ",
        " ",
        "    ",
        "ts",
        "#",
        "- ",
        "**",
        "中文",
        "x",
      ),
      { maxLength: 5 },
    )
    .map((pieces) => pieces.join(""));

  // The one other exception is the note's list indent unit: an edit that
  // changes it (see NoteContext) may change every indented list line's level.
  test("editing one line redraws another only when its place in a block, or the indent unit, changed", () => {
    fc.assert(
      fc.property(
        fc.array(line, { minLength: 1, maxLength: 10 }),
        fc.nat(),
        line,
        (lines, pick, replacement) => {
          const index = pick % lines.length;
          const edited = lines.with(index, replacement);
          const before = parseNoteText(lines.join("\n"));
          const after = parseNoteText(edited.join("\n"));
          const [contextBefore, contextAfter] = [noteContextOf(before), noteContextOf(after)];
          if (contextBefore.indentUnit !== contextAfter.indentUnit) return;
          for (const other of lines.keys()) {
            if (other === index) continue;
            if (!sameBlockLine(contextBefore.blocks[other], contextAfter.blocks[other])) continue;
            expect(describeNoteLine(after, other)).toEqual(describeNoteLine(before, other));
          }
        },
      ),
    );
  });

  test("any note is described; every line's spans cover it exactly", () => {
    fc.assert(
      fc.property(fc.array(line, { minLength: 1, maxLength: 10 }), (lines) => {
        const raw = lines.join("\n");
        for (const [index, description] of describeNote(raw).entries()) {
          let next = 0;
          for (const span of description.spans) {
            expect(span.from).toBe(next);
            expect(span.to).toBeGreaterThan(span.from);
            next = span.to;
          }
          expect(next).toBe(lines[index]?.length);
        }
      }),
    );
  });
});
