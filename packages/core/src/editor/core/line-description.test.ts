import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { describeLine, parseNoteText } from "./index.ts";
import { headingMarkEnd, listIndentUnit } from "./line-description.ts";

/** Text of one line, rich in the characters Markdown cares about. */
const lineText = fc
  .array(
    fc.oneof(
      fc.string({ unit: "grapheme", maxLength: 4 }),
      fc.constantFrom(
        "#",
        "##",
        "###",
        " ",
        "  ",
        "\t",
        "*",
        "**",
        "`",
        "==",
        "~~",
        "---",
        "|",
        "- ",
        "+ ",
        "12. ",
        "3) ",
        "中文",
        "👩‍👩‍👧",
      ),
    ),
    { maxLength: 8 },
  )
  .map((pieces) => pieces.join("").replaceAll(/[\r\n]/g, ""));

/** How to draw each line of the note `raw`, in order. */
const describeNote = (raw: string) =>
  parseNoteText(raw).lines.map(({ text }) => describeLine(text));

describe("describing a line for rendering", () => {
  test("an empty or whitespace-only line is blank: the break between paragraphs", () => {
    expect(describeLine("").kind).toBe("blank");
    expect(describeLine("  \t").kind).toBe("blank");
  });

  test("a line with text is body text, even when it is Markdown not rendered yet", () => {
    for (const text of ["一行字", "[連結](https://example.com)", "[[筆記]]", " x "]) {
      expect(describeLine(text).kind).toBe("body");
    }
  });

  test("a line starting with one to six # and a space is a heading of that level", () => {
    expect(describeLine("# 標題")).toEqual({
      kind: "heading",
      level: 1,
      spans: [
        { from: 0, to: 2, role: "heading-mark", styles: [] },
        { from: 2, to: 4, role: "text", styles: [] },
      ],
    });
    for (const level of [1, 2, 3, 4, 5, 6]) {
      const text = `${"#".repeat(level)} Title`;
      expect(describeLine(text)).toMatchObject({ kind: "heading", level });
    }
  });

  test("# without a space after it is plain text, as in CommonMark", () => {
    expect(describeLine("#標題")).toEqual({
      kind: "body",
      spans: [{ from: 0, to: 3, role: "text", styles: [] }],
    });
    expect(describeLine("####### seven").kind).toBe("body");
    expect(describeLine("#hashtag and # later").kind).toBe("body");
  });

  test("a heading may be empty, indented up to three spaces, or separated by a tab", () => {
    expect(describeLine("##")).toEqual({
      kind: "heading",
      level: 2,
      spans: [{ from: 0, to: 2, role: "heading-mark", styles: [] }],
    });
    expect(describeLine("   ### 三")).toEqual({
      kind: "heading",
      level: 3,
      spans: [
        { from: 0, to: 7, role: "heading-mark", styles: [] },
        { from: 7, to: 8, role: "text", styles: [] },
      ],
    });
    expect(describeLine("#\tTab")).toMatchObject({ kind: "heading", level: 1 });
    expect(describeLine("    # code").kind).not.toBe("heading");
  });

  test("a heading's opening mark ends after its #s and the spaces that follow them", () => {
    expect(headingMarkEnd("## 標題")).toBe(3);
    expect(headingMarkEnd("   #\t\t標題 #")).toBe(6);
    expect(headingMarkEnd("###")).toBe(3);
    for (const text of ["", "正文", "#標題", "####### 七", "    # code"]) {
      expect(headingMarkEnd(text)).toBeUndefined();
    }
  });

  test("#s at the end of a heading, after a space, close it: faint marks, not heading text", () => {
    expect(describeLine("# 標題 ##")).toEqual({
      kind: "heading",
      level: 1,
      spans: [
        { from: 0, to: 2, role: "heading-mark", styles: [] },
        { from: 2, to: 5, role: "text", styles: [] },
        { from: 5, to: 7, role: "mark", styles: [] },
      ],
    });
    expect(describeLine("## 標題 #  \t")).toEqual({
      kind: "heading",
      level: 2,
      spans: [
        { from: 0, to: 3, role: "heading-mark", styles: [] },
        { from: 3, to: 6, role: "text", styles: [] },
        { from: 6, to: 7, role: "mark", styles: [] },
        { from: 7, to: 10, role: "text", styles: [] },
      ],
    });
  });

  test("a heading of only #s is empty: the second run closes it", () => {
    expect(describeLine("### ###")).toEqual({
      kind: "heading",
      level: 3,
      spans: [
        { from: 0, to: 4, role: "heading-mark", styles: [] },
        { from: 4, to: 7, role: "mark", styles: [] },
      ],
    });
    expect(describeLine("# #").spans.map((span) => span.role)).toEqual(["heading-mark", "mark"]);
  });

  test("#s that touch the text, are escaped, or are followed by text are heading text", () => {
    for (const text of ["# foo#", "# foo \\#", "## a ## b", "# 標題#"]) {
      const description = describeLine(text);
      expect(description.kind).toBe("heading");
      expect(description.spans.slice(1)).toEqual([
        { from: description.spans[0]?.to, to: text.length, role: "text", styles: [] },
      ]);
    }
  });

  test("a line of three or more -, * or _ is a divider, drawn as one faint mark", () => {
    expect(describeLine("---")).toEqual({
      kind: "divider",
      spans: [{ from: 0, to: 3, role: "mark", styles: [] }],
    });
    for (const text of ["***", "___", "-----", " - - -", "   ***", "_ _ _ ", "*\t*\t*"]) {
      expect(describeLine(text)).toEqual({
        kind: "divider",
        spans: [{ from: 0, to: text.length, role: "mark", styles: [] }],
      });
    }
  });

  test("a line that is not only three or more of one of -, * or _ is not a divider", () => {
    for (const text of ["--", "**", "-*-", "--- a", "    ---", "===", "- -", "~~~"]) {
      expect(describeLine(text).kind).not.toBe("divider");
    }
  });

  test("--- under a paragraph is a divider and leaves the line above alone (no Setext headings)", () => {
    const [above, divider] = describeNote("一段文字\n---");
    expect(above?.kind).toBe("body");
    expect(divider?.kind).toBe("divider");
    expect(describeNote("一段文字\n===").map((line) => line.kind)).toEqual(["body", "body"]);
  });

  test("**text** is strong; its ** are inline marks that know the range they delimit", () => {
    const styled = { from: 0, to: 6 };
    expect(describeLine("**粗體**")).toEqual({
      kind: "body",
      spans: [
        { from: 0, to: 2, role: "inline-mark", styles: ["strong"], styled },
        { from: 2, to: 4, role: "text", styles: ["strong"] },
        { from: 4, to: 6, role: "inline-mark", styles: ["strong"], styled },
      ],
    });
  });

  test("each pair of nested inline marks knows its own range", () => {
    const marksOf = (text: string) =>
      describeLine(text).spans.flatMap(({ from, to, role, styled }) =>
        role === "inline-mark"
          ? [[text.slice(from, to), text.slice(styled?.from, styled?.to)]]
          : [],
      );
    expect(marksOf("甲**粗==亮==**乙")).toEqual([
      ["**", "**粗==亮==**"],
      ["==", "==亮=="],
      ["==", "==亮=="],
      ["**", "**粗==亮==**"],
    ]);
    expect(marksOf("***都***")).toEqual([
      ["*", "***都***"],
      ["**", "**都**"],
      ["**", "**都**"],
      ["*", "***都***"],
    ]);
    expect(marksOf("[~~刪~~`碼`](https://a.b)")).toEqual([
      ["~~", "~~刪~~"],
      ["~~", "~~刪~~"],
      ["`", "`碼`"],
      ["`", "`碼`"],
    ]);
  });

  test("source that always shows is no inline mark: a divider, a table's |, a heading's closing #s, an embed", () => {
    const texts = ["---", "| 甲 | 乙 |", "|---|---|", "# 標題 #", "圖 ![[a.png]]", "**未閉合"];
    const withInlineMark = texts.filter((text) =>
      describeLine(text).spans.some((span) => span.role === "inline-mark"),
    );
    expect(withInlineMark).toEqual([]);
  });

  describe("inline styles, by CommonMark's delimiter rules (CJK-friendly) on one line", () => {
    /**
     * The line as a compact string: marks in brackets, styled text in braces
     * with its styles outermost first, plain text as it is.
     */
    const shape = (text: string): string =>
      describeLine(text)
        .spans.map((span) => {
          const raw = text.slice(span.from, span.to);
          if (span.role === "mark" || span.role === "inline-mark") return `[${raw}]`;
          if (span.role === "heading-mark") return `(${raw})`;
          return span.styles.length === 0 ? raw : `{${span.styles.join("+")}:${raw}}`;
        })
        .join("");

    test("*text* is em and `text` is code, their delimiters marks", () => {
      expect(shape("*斜體*")).toBe("[*]{em:斜體}[*]");
      expect(shape("用 `git log` 看")).toBe("用 [`]{code:git log}[`] 看");
      expect(describeLine("`x`").spans[0]).toEqual({
        from: 0,
        to: 1,
        role: "inline-mark",
        styles: ["code"],
        styled: { from: 0, to: 3 },
      });
    });

    test("delimiters that are never closed are plain text", () => {
      for (const text of ["**粗體", "*斜體", "斜體*", "`code", "**", "a****b", "a ** b"]) {
        expect(shape(text)).toBe(text);
      }
      expect(shape("``a`")).toBe("``a`");
      expect(shape("**a*")).toBe("*[*]{em:a}[*]");
      expect(shape("***a**")).toBe("*[**]{strong:a}[**]");
    });

    test("* surrounded by spaces, as in a list or arithmetic, is plain text", () => {
      expect(shape("* 清單")).toBe("* 清單");
      expect(shape("2 * 3 * 4")).toBe("2 * 3 * 4");
    });

    test("* between ASCII letters or digits is plain text, so 2*3*4 stays arithmetic", () => {
      expect(shape("2*3*4")).toBe("2*3*4");
      expect(shape("a**b**c")).toBe("a**b**c");
      expect(shape("用 *a* 和 *b*")).toBe("用 [*]{em:a}[*] 和 [*]{em:b}[*]");
    });

    test("* inside CJK text still emphasises, since Chinese has no spaces between words", () => {
      expect(shape("中文*強調*中文")).toBe("中文[*]{em:強調}[*]中文");
      expect(shape("這是**粗體**，對吧")).toBe("這是[**]{strong:粗體}[**]，對吧");
    });

    test("CJK punctuation next to a delimiter does not stop emphasis (the CJK-friendly amendment)", () => {
      expect(shape("答案是：*在咖啡店，我只是寫字的人。*角色變簡單了")).toBe(
        "答案是：[*]{em:在咖啡店，我只是寫字的人。}[*]角色變簡單了",
      );
      expect(shape("**「粗體」**中文")).toBe("[**]{strong:「粗體」}[**]中文");
      expect(shape("中文**粗體**。")).toBe("中文[**]{strong:粗體}[**]。");
      expect(shape("「*斜體*」")).toBe("「[*]{em:斜體}[*]」");
      expect(shape("한국어**「굵게」**입니다")).toBe("한국어[**]{strong:「굵게」}[**]입니다");
    });

    test("next to non-CJK punctuation and letters, emphasis keeps CommonMark's rules", () => {
      expect(shape('a*"b"*c')).toBe('a*"b"*c');
      expect(shape('**"bold"**text')).toBe('**"bold"**text');
      expect(shape("**(粗)**")).toBe("[**]{strong:(粗)}[**]");
    });

    test("a variation selector after a character counts as that character", () => {
      // ! followed by U+FE00 is still non-CJK punctuation, so * before x cannot close.
      expect(shape("*斜!\u{FE00}*x")).toBe("*斜!\u{FE00}*x");
      // 葛 followed by U+E0100 is still an ideograph, so * before " can open.
      expect(shape('葛\u{E0100}*"斜"*')).toBe('葛\u{E0100}[*]{em:"斜"}[*]');
    });

    test("emphasis nests: ***both***, em inside strong, strong inside em", () => {
      expect(shape("***粗斜***")).toBe("[*][**]{em+strong:粗斜}[**][*]");
      expect(shape("**粗*斜*粗**")).toBe("[**]{strong:粗}[*]{strong+em:斜}[*]{strong:粗}[**]");
      expect(shape("*a **b** c*")).toBe("[*]{em:a }[**]{em+strong:b}[**]{em: c}[*]");
    });

    test("the rule of three: a delimiter that can open and close does not pair across ** wrongly", () => {
      expect(shape("*甲**乙**丙*")).toBe("[*]{em:甲}[**]{em+strong:乙}[**]{em:丙}[*]");
      expect(shape("*甲**乙*")).toBe("[*]{em:甲**乙}[*]");
    });

    test("code spans take precedence over emphasis; * inside code is plain", () => {
      expect(shape("*a `*` b*")).toBe("[*]{em:a }[`]{em+code:*}[`]{em: b}[*]");
      expect(shape("`a*b`*c*")).toBe("[`]{code:a*b}[`][*]{em:c}[*]");
      expect(shape("*a`b*`c")).toBe("*a[`]{code:b*}[`]c");
      expect(shape("``a`b``")).toBe("[``]{code:a`b}[``]");
    });

    test("a backslash keeps the next * or ` plain", () => {
      expect(shape("\\*a*")).toBe("\\*a*");
      expect(shape("\\`a`")).toBe("\\`a`");
    });

    test("==text== is highlight; its == are marks", () => {
      expect(shape("這是==重點==喔")).toBe("這是[==]{highlight:重點}[==]喔");
      expect(shape("==highlight== this")).toBe("[==]{highlight:highlight}[==] this");
    });

    test("~~text~~ is strike; its ~~ are marks", () => {
      expect(shape("~~刪掉~~了")).toBe("[~~]{strike:刪掉}[~~]了");
    });

    test("== and ~~ follow the emphasis rules: one line, unclosed or unflanked is plain", () => {
      for (const text of ["==重點", "重點==", "~~刪", "a == b == c", "~~ x ~~", "a==b==c"]) {
        expect(shape(text)).toBe(text);
      }
      // Only runs of exactly two pair; = and ~ never pair with each other.
      expect(shape("===a===")).toBe("===a===");
      expect(shape("~a~")).toBe("~a~");
      expect(shape("==a~~")).toBe("==a~~");
      expect(shape("\\==a==")).toBe("\\==a==");
      const [first] = parseNoteText("==開頭\n結尾==").lines.map(({ text }) => shape(text));
      expect(first).toBe("==開頭");
    });

    test("== and ~~ nest with strong, em and code either way", () => {
      expect(shape("==**粗**==")).toBe("[==][**]{highlight+strong:粗}[**][==]");
      expect(shape("**==亮==**")).toBe("[**][==]{strong+highlight:亮}[==][**]");
      expect(shape("~~*斜*~~")).toBe("[~~][*]{strike+em:斜}[*][~~]");
      expect(shape("==~~兩者~~==")).toBe("[==][~~]{highlight+strike:兩者}[~~][==]");
      expect(shape("~~`code`~~")).toBe("[~~][`]{strike+code:code}[`][~~]");
      expect(shape("`==a==`")).toBe("[`]{code:==a==}[`]");
      expect(shape("**a ~~b** c~~")).toBe("[**]{strong:a ~~b}[**] c~~");
    });

    test("a table row's | are faint marks; the rest of the row is ordinary text", () => {
      expect(describeLine("| 名稱 | **值** |").kind).toBe("body");
      expect(shape("| 名稱 | **值** |")).toBe("[|] 名稱 [|] [**]{strong:值}[**] [|]");
      expect(shape("  |a|b")).toBe("  [|]a[|]b");
      // An escaped | or one inside a code span is cell text.
      expect(shape("| a \\| b | `x|y` |")).toBe("[|] a \\| b [|] [`]{code:x|y}[`] [|]");
    });

    test("a table's delimiter row is faint marks throughout", () => {
      for (const text of ["|---|---|", "| :--- | ---: |", "--- | ---", "|:-:|"]) {
        expect(shape(text)).toBe(`[${text}]`);
      }
    });

    test("| in a line that does not start like a table row is plain text", () => {
      expect(shape("a | b")).toBe("a | b");
      expect(shape("    | 程式碼縮排")).toBe("    | 程式碼縮排");
    });

    test("heading text carries inline styles too", () => {
      expect(shape("## **粗** 標題")).toBe("(## )[**]{strong:粗}[**] 標題");
    });

    test("emphasis never spans lines: * on the next line leaves this one alone", () => {
      const [first, second] = describeNote("*開頭\n結尾*");
      expect(first).toEqual(describeLine("*開頭"));
      expect(first?.spans.map((span) => span.role)).toEqual(["text"]);
      expect(second?.spans.map((span) => span.role)).toEqual(["text"]);
    });
  });

  describe("lists", () => {
    test("a line starting with -, * or + and a space is an unordered list item", () => {
      expect(describeLine("- 項目")).toEqual({
        kind: "list-item",
        ordered: false,
        level: 1,
        marker: { from: 0, to: 1 },
        spans: [
          { from: 0, to: 1, role: "bullet-mark", styles: [] },
          { from: 1, to: 2, role: "hanging-space", styles: [] },
          { from: 2, to: 4, role: "text", styles: [] },
        ],
      });
      for (const text of ["* 項目", "+ 項目", "-\t項目", "- "]) {
        expect(describeLine(text)).toMatchObject({ kind: "list-item", ordered: false, level: 1 });
      }
    });

    test("a marker needs a space or tab after it, so - alone, -x and -- are body text", () => {
      for (const text of ["-", "-項目", "--", "1.", "1.項目", "a. 項目", "1234567890. 太長"]) {
        expect(describeLine(text).kind).toBe("body");
      }
    });

    test("one to nine digits and . or ) start an ordered list item", () => {
      expect(describeLine("10. 第十項")).toEqual({
        kind: "list-item",
        ordered: true,
        level: 1,
        marker: { from: 0, to: 3 },
        spans: [
          { from: 0, to: 3, role: "line-mark", styles: [] },
          { from: 3, to: 4, role: "hanging-space", styles: [] },
          { from: 4, to: 7, role: "text", styles: [] },
        ],
      });
      expect(describeLine("1) 項目")).toMatchObject({ kind: "list-item", ordered: true });
    });

    test("the indent sets the level, one level per unit; a tab is always one level", () => {
      const levels = (unit: number, ...lines: string[]) =>
        lines.map((text) => {
          const description = describeLine(text, unit);
          return description.kind === "list-item" ? description.level : undefined;
        });
      expect(levels(2, "- 一", "  - 二", "    - 三", "   1. 二")).toEqual([1, 2, 3, 2]);
      expect(levels(4, "- 一", "    - 二", "        - 三")).toEqual([1, 2, 3]);
      for (const unit of [2, 4]) {
        expect(levels(unit, "- 一", "\t- 二", "\t\t- 三")).toEqual([1, 2, 3]);
      }
    });

    test("the indent unit is four spaces when every item is indented by fours, else two", () => {
      expect(listIndentUnit(["- 一", "  - 二", "    - 三"])).toBe(2);
      expect(listIndentUnit(["- 一", "    - 二", "        - 三"])).toBe(4);
      expect(listIndentUnit(["1. 一", "   - 二", "     - 三"])).toBe(2);
      expect(listIndentUnit(["- 一", "    - 二", "  - 二"])).toBe(2);
      expect(listIndentUnit(["- 一", "\t- 二"])).toBe(2);
      expect(listIndentUnit(["一段", " 縮排的正文", "- 一"])).toBe(2);
      expect(listIndentUnit([])).toBe(2);
    });

    test("an unordered item's marker and the indent before it are one bullet mark", () => {
      expect(describeLine("  * 二").spans.slice(0, 2)).toEqual([
        { from: 0, to: 3, role: "bullet-mark", styles: [] },
        { from: 3, to: 4, role: "hanging-space", styles: [] },
      ]);
    });

    test("an item's text carries inline styles", () => {
      expect(describeLine("- **粗** 字").spans.slice(2)).toEqual([
        { from: 2, to: 4, role: "inline-mark", styles: ["strong"], styled: { from: 2, to: 7 } },
        { from: 4, to: 5, role: "text", styles: ["strong"] },
        { from: 5, to: 7, role: "inline-mark", styles: ["strong"], styled: { from: 2, to: 7 } },
        { from: 7, to: 9, role: "text", styles: [] },
      ]);
    });

    test("an indented line without a marker continues the item whose text it lines up with", () => {
      expect(describeLine("  延續")).toEqual({
        kind: "list-continuation",
        level: 1,
        spans: [
          { from: 0, to: 2, role: "hanging-space", styles: [] },
          { from: 2, to: 4, role: "text", styles: [] },
        ],
      });
      const level = (text: string, unit: number) => {
        const description = describeLine(text, unit);
        return description.kind === "list-continuation" ? description.level : undefined;
      };
      expect(level("   一的延續", 2)).toBe(1);
      expect(level("    二的延續", 2)).toBe(2);
      expect(level("      二的延續", 4)).toBe(2);
      expect(level("\t二的延續", 2)).toBe(1);
      expect(level("\t\t三的延續", 4)).toBe(2);
      expect(describeLine(" 一格").kind).toBe("body");
    });
  });

  describe("task lines", () => {
    test("a list item starting with [ ] is an open task; its marker and box are one task mark", () => {
      expect(describeLine("- [ ] 買咖啡豆")).toEqual({
        kind: "task",
        state: "open",
        ordered: false,
        level: 1,
        marker: { from: 0, to: 1 },
        box: { from: 2, to: 5 },
        spans: [
          { from: 0, to: 5, role: "task-mark", styles: [] },
          { from: 5, to: 6, role: "hanging-space", styles: [] },
          { from: 6, to: 10, role: "text", styles: [] },
        ],
      });
    });

    test("[x] and [X] are done", () => {
      expect(describeLine("- [x] 完成")).toMatchObject({ kind: "task", state: "done" });
      expect(describeLine("* [X] 完成")).toMatchObject({ kind: "task", state: "done" });
    });

    test("[-] is cancelled, a task like the others", () => {
      expect(describeLine("- [-] 取消")).toMatchObject({
        kind: "task",
        state: "cancelled",
        marker: { from: 0, to: 1 },
        box: { from: 2, to: 5 },
        spans: [
          { from: 0, to: 5, role: "task-mark", styles: [] },
          { from: 5, to: 6, role: "hanging-space", styles: [] },
          { from: 6, to: 8, role: "text", styles: [] },
        ],
      });
      expect(describeLine("  * [-] 二", 2)).toMatchObject({
        kind: "task",
        state: "cancelled",
        level: 2,
      });
      expect(describeLine("> - [-] 引用")).toMatchObject({
        kind: "task",
        state: "cancelled",
        quoteDepth: 1,
      });
    });

    test("any list marker can start a task, at any level", () => {
      expect(describeLine("  + [ ] 二", 2)).toMatchObject({ kind: "task", level: 2 });
      expect(describeLine("\t- [x] 二", 2)).toMatchObject({ kind: "task", level: 2 });
      expect(describeLine("1. [ ] 一")).toMatchObject({
        kind: "task",
        ordered: true,
        marker: { from: 0, to: 2 },
        box: { from: 3, to: 6 },
      });
    });

    test("an empty task, with or without the space after its box, is still a task", () => {
      expect(describeLine("- [ ] ").spans.map((span) => span.role)).toEqual([
        "task-mark",
        "hanging-space",
      ]);
      expect(describeLine("- [ ]")).toMatchObject({
        kind: "task",
        spans: [{ from: 0, to: 5, role: "task-mark", styles: [] }],
      });
    });

    test("a box needs a space, x, X or - inside and a space or the line end after it; otherwise the line is a plain item", () => {
      for (const text of [
        "- [] 項目",
        "- [/] 項目",
        "- [>] 項目",
        "- [xx] 項目",
        "- [ ]項目",
        "- [-]項目",
        "-[ ] 項目",
      ]) {
        expect(describeLine(text).kind).not.toBe("task");
      }
      expect(describeLine("- [x]").kind).toBe("task");
      expect(describeLine("- [-]").kind).toBe("task");
      expect(describeLine("- [/] 項目").kind).toBe("list-item");
    });

    test("a task in a quote is a task with the quote's depth, its box after the >", () => {
      expect(describeLine("> - [x] 引用裡的任務")).toMatchObject({
        kind: "task",
        state: "done",
        quoteDepth: 1,
        level: 1,
        marker: { from: 2, to: 3 },
        box: { from: 4, to: 7 },
      });
      expect(describeLine("> - [ ] 任務").spans.map((span) => span.role)).toEqual([
        "line-mark",
        "hanging-space",
        "task-mark",
        "hanging-space",
        "text",
      ]);
    });

    test("a task's text carries inline styles", () => {
      expect(describeLine("- [ ] *斜*").spans.slice(2)).toEqual([
        { from: 6, to: 7, role: "inline-mark", styles: ["em"], styled: { from: 6, to: 9 } },
        { from: 7, to: 8, role: "text", styles: ["em"] },
        { from: 8, to: 9, role: "inline-mark", styles: ["em"], styled: { from: 6, to: 9 } },
      ]);
    });
  });

  test("its spans cover the whole line, in order, without gaps or overlaps", () => {
    fc.assert(
      fc.property(lineText, (text) => {
        let next = 0;
        for (const span of describeLine(text).spans) {
          expect(span.from).toBe(next);
          expect(span.to).toBeGreaterThan(span.from);
          next = span.to;
        }
        expect(next).toBe(text.length);
      }),
    );
  });

  test("a blank line always separates paragraphs; a single newline never does", () => {
    const filled = lineText.filter((text) => text.trim() !== "");
    const gap = fc.constantFrom("", " ", "\t", "  \t ");
    fc.assert(
      fc.property(
        fc.array(fc.array(filled, { minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 4 }),
        gap,
        (paragraphs, blank) => {
          const raw = paragraphs.map((lines) => lines.join("\n")).join(`\n${blank}\n`);
          // Group the lines back into paragraphs, starting a new one at each blank line.
          const found: string[][] = [[]];
          for (const line of raw.split("\n")) {
            if (describeLine(line).kind === "blank") found.push([]);
            else found.at(-1)?.push(line);
          }
          expect(found).toEqual(paragraphs);
        },
      ),
    );
  });

  // With the indent unit given. In a note, the unit is read from every line
  // (see NoteContext), the one document-wide exception besides blocks; the
  // property with both is in blocks.test.ts.
  test("a line's description depends only on that line: changing other lines leaves it alone", () => {
    fc.assert(
      fc.property(
        fc.array(lineText, { minLength: 1, maxLength: 6 }),
        fc.array(lineText, { minLength: 1, maxLength: 6 }),
        fc.nat(),
        (lines, others, pick) => {
          const index = pick % lines.length;
          const line = lines[index] ?? "";
          const changed = Array.from({ length: Math.max(others.length, index + 1) }, (_, i) =>
            i === index ? line : (others[i] ?? ""),
          );
          const before = describeNote(lines.join("\n"));
          const after = describeNote(changed.join("\n"));
          expect(after[index]).toEqual(before[index]);
        },
      ),
    );
  });
});
