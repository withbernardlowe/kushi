import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { lineCount, lineText, parseNoteText, serializeNoteText } from "./index.ts";

/** Text built from pieces that stress line handling: CRLF, lone CR, trailing spaces, emoji. */
const awkwardText = fc
  .array(
    fc.oneof(
      fc.string({ unit: "grapheme" }),
      fc.constantFrom("\n", "\r\n", "\r", " ", "\t", "  \n", "👩‍👩‍👧", "é", "中文"),
    ),
  )
  .map((pieces) => pieces.join(""));

describe("reading and writing a note", () => {
  test("gives back every byte of any text it read", () => {
    fc.assert(
      fc.property(fc.oneof(awkwardText, fc.string({ unit: "binary" })), (text) => {
        expect(serializeNoteText(parseNoteText(text))).toBe(text);
      }),
    );
  });

  test("splits text into lines at LF and CRLF, keeping the empty last line after a final newline", () => {
    const note = parseNoteText("# Title\r\nbody  \n\nlast\n");
    expect(lineCount(note)).toBe(5);
    expect([0, 1, 2, 3, 4].map((i) => lineText(note, i))).toEqual([
      "# Title",
      "body  ",
      "",
      "last",
      "",
    ]);
  });

  test("an empty note has one empty line", () => {
    const note = parseNoteText("");
    expect(lineCount(note)).toBe(1);
    expect(lineText(note, 0)).toBe("");
  });
});
