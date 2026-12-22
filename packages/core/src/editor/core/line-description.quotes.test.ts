import { describe, expect, test } from "vitest";
import { describeLine } from "./index.ts";

/** Each span as its raw text, role and, for a hanging span, the level it hangs at. */
const hangs = (text: string) =>
  describeLine(text).spans.map((span) => ({
    raw: text.slice(span.from, span.to),
    role: span.role,
    ...(span.hangLevel === undefined ? {} : { hangLevel: span.hangLevel }),
  }));

describe("quotes in a line's description", () => {
  test("> and a space start a quote: the > hangs, the space hangs right before the text", () => {
    expect(describeLine("> 引用")).toEqual({
      kind: "quote",
      depth: 1,
      spans: [
        { from: 0, to: 1, role: "line-mark", styles: [], hangLevel: 1 },
        { from: 1, to: 2, role: "hanging-space", styles: [], hangLevel: 1 },
        { from: 2, to: 4, role: "text", styles: [] },
      ],
    });
    expect(describeLine(">引用")).toMatchObject({ kind: "quote", depth: 1 });
    expect(describeLine("   > 引用")).toMatchObject({ kind: "quote", depth: 1 });
  });

  test("each further > is one level deeper, and hangs at its own level", () => {
    expect(describeLine("> > 二層")).toMatchObject({ kind: "quote", depth: 2 });
    expect(describeLine(">> 二層")).toMatchObject({ kind: "quote", depth: 2 });
    expect(describeLine("> > > 三層")).toMatchObject({ kind: "quote", depth: 3 });
    expect(hangs("> > 二層")).toEqual([
      { raw: ">", role: "line-mark", hangLevel: 1 },
      { raw: " ", role: "hanging-space", hangLevel: 1 },
      { raw: ">", role: "line-mark", hangLevel: 2 },
      { raw: " ", role: "hanging-space", hangLevel: 2 },
      { raw: "二層", role: "text" },
    ]);
  });

  test("an indent before the > is part of its line mark", () => {
    expect(hangs("  > 引用")[0]).toEqual({ raw: "  >", role: "line-mark", hangLevel: 1 });
  });

  test("a > with nothing after it is an empty quote line, not a blank line", () => {
    expect(describeLine(">")).toMatchObject({ kind: "quote", depth: 1 });
    expect(describeLine("> ")).toMatchObject({ kind: "quote", depth: 1 });
    expect(describeLine("> >")).toMatchObject({ kind: "quote", depth: 2 });
  });

  test("four spaces before the > make it plain indented text, as in CommonMark", () => {
    expect(describeLine("    > 不是引用").kind).not.toBe("quote");
  });

  test("a quote's text carries inline styles and links", () => {
    expect(describeLine("> **粗**").spans.slice(2)).toEqual([
      { from: 2, to: 4, role: "inline-mark", styles: ["strong"], styled: { from: 2, to: 7 } },
      { from: 4, to: 5, role: "text", styles: ["strong"] },
      { from: 5, to: 7, role: "inline-mark", styles: ["strong"], styled: { from: 2, to: 7 } },
    ]);
    const link = describeLine("> [文字](https://example.com)").spans.find(
      (span) => span.link !== undefined,
    );
    expect(link?.link).toMatchObject({ kind: "external", from: 2, url: "https://example.com" });
  });

  test("a callout's [!note] is plain quote text", () => {
    expect(hangs("> [!note] 標題")).toEqual([
      { raw: ">", role: "line-mark", hangLevel: 1 },
      { raw: " ", role: "hanging-space", hangLevel: 1 },
      { raw: "[!note] 標題", role: "text" },
    ]);
  });

  test("a list item in a quote is a list item one level per > deeper", () => {
    expect(describeLine("> - 項目")).toEqual({
      kind: "list-item",
      ordered: false,
      level: 1,
      quoteDepth: 1,
      marker: { from: 2, to: 3 },
      spans: [
        { from: 0, to: 1, role: "line-mark", styles: [], hangLevel: 1 },
        { from: 1, to: 2, role: "hanging-space", styles: [], hangLevel: 1 },
        { from: 2, to: 3, role: "bullet-mark", styles: [] },
        { from: 3, to: 4, role: "hanging-space", styles: [] },
        { from: 4, to: 6, role: "text", styles: [] },
      ],
    });
    expect(describeLine("> >   1. 二層")).toMatchObject({
      kind: "list-item",
      ordered: true,
      level: 2,
      quoteDepth: 2,
      marker: { from: 6, to: 8 },
    });
  });

  test("an indented line in a quote continues a list item in it", () => {
    expect(describeLine(">   續")).toMatchObject({
      kind: "list-continuation",
      level: 1,
      quoteDepth: 1,
    });
  });

  test("a heading or divider inside a quote is quote text", () => {
    expect(describeLine("> # 標題")).toMatchObject({ kind: "quote", depth: 1 });
    expect(describeLine("> ---")).toMatchObject({ kind: "quote", depth: 1 });
  });

  test("lines outside a quote carry no quote depth or hang level", () => {
    for (const text of ["- 項目", "  延續", "正文"]) {
      const description = describeLine(text);
      expect(description).not.toHaveProperty("quoteDepth");
      expect(description.spans.every((span) => span.hangLevel === undefined)).toBe(true);
    }
  });
});
