import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { describeLine } from "./index.ts";

/**
 * The line as a compact string: link marks in angle brackets, inline marks
 * in square brackets, styled text in braces with its styles outermost
 * first, plain text as it is.
 */
const shape = (text: string): string =>
  describeLine(text)
    .spans.map((span) => {
      const raw = text.slice(span.from, span.to);
      if (span.role === "link-mark") return `<${raw}>`;
      if (span.role === "link-separator") return `<<${raw}>>`;
      if (span.role === "mark" || span.role === "inline-mark") return `[${raw}]`;
      return span.styles.length === 0 ? raw : `{${span.styles.join("+")}:${raw}}`;
    })
    .join("");

/** The URLs of the links in `text`, in order. */
const urls = (text: string): string[] => [
  ...new Set(
    describeLine(text).spans.flatMap((span) =>
      span.link?.kind === "external" ? [span.link.url] : [],
    ),
  ),
];

describe("external links in a line's description", () => {
  test("[text](url): the text is link text, the brackets and url are link marks", () => {
    const link = {
      kind: "external",
      from: 2,
      to: 27,
      text: { from: 3, to: 5 },
      destination: { from: 7, to: 26 },
      url: "https://example.com",
      urlEnd: 26,
    };
    expect(describeLine("前面[文字](https://example.com)後面")).toEqual({
      kind: "body",
      spans: [
        { from: 0, to: 2, role: "text", styles: [] },
        { from: 2, to: 3, role: "link-mark", styles: ["link"], link },
        { from: 3, to: 5, role: "text", styles: ["link"], link },
        { from: 5, to: 27, role: "link-mark", styles: ["link"], link },
        { from: 27, to: 29, role: "text", styles: [] },
      ],
    });
  });
});

describe("links in list items", () => {
  test("a list item's text holds links after its hanging marker", () => {
    const description = describeLine("  - 讀 [書](https://a.com) 和 https://b.com");
    expect(description.kind).toBe("list-item");
    expect(description.spans.slice(0, 2).map((span) => span.role)).toEqual([
      "bullet-mark",
      "hanging-space",
    ]);
    expect(urls("  - 讀 [書](https://a.com) 和 https://b.com")).toEqual([
      "https://a.com",
      "https://b.com",
    ]);
  });

  test("a list continuation's text holds links after its hanging indent", () => {
    expect(describeLine("  見 [這裡](u)").kind).toBe("list-continuation");
    expect(urls("  見 [這裡](u)")).toEqual(["u"]);
  });
});

describe("links, in CommonMark's order: code spans, then links, then emphasis", () => {
  test("bold and italic in link text are drawn; the destination is not parsed", () => {
    expect(shape("[**粗**和*斜*](https://a.com/*x*)")).toBe(
      "<[>[**]{link+strong:粗}[**]{link:和}[*]{link+em:斜}[*]<](https://a.com/*x*)>",
    );
  });

  test("emphasis around a link contains it; emphasis does not pair across its edges", () => {
    expect(shape("**[粗](u)**")).toBe("[**]<[>{strong+link:粗}<](u)>[**]");
    expect(shape("*a [b* c](u)")).toBe("*a <[>{link:b* c}<](u)>");
  });

  test("a code span wins over a link that crosses it", () => {
    expect(shape("[a`](u)`")).toBe("[a[`]{code:](u)}[`]");
    expect(shape("[`code`](u)")).toBe("<[>[`]{link+code:code}[`]<](u)>");
  });

  test('[text](url "title") hides the title with the url', () => {
    expect(shape('[文字](https://a.com "標題")')).toBe('<[>{link:文字}<](https://a.com "標題")>');
    expect(urls('[文字](https://a.com "標題")')).toEqual(["https://a.com"]);
    expect(urls("[a](<https://a.com/b c>) [b](https://a.com/\\(x\\))")).toEqual([
      "https://a.com/b c",
      "https://a.com/(x)",
    ]);
    expect(urls("[a](https://a.com/(b))")).toEqual(["https://a.com/(b)"]);
  });

  test("a link knows where its URL ends in the line: before a closing >, after the url otherwise", () => {
    const urlEnds = (text: string) =>
      describeLine(text).spans.flatMap((span) =>
        span.link?.kind === "external" && span.role === "text" ? [span.link.urlEnd] : [],
      );
    expect(urlEnds("[a](<https://a.com/b c>)")).toEqual([22]);
    expect(urlEnds('[a](https://a.com "t")')).toEqual([17]);
    expect(urlEnds("見 https://a.com 。")).toEqual([15]);
  });

  test("until the closing ) is typed, a link is plain text", () => {
    const typed = '[文字](https://a.com "標題")';
    for (let end = 0; end < typed.length; end++) {
      expect(urls(typed.slice(0, end))).toEqual([]);
    }
    expect(urls(typed)).toEqual(["https://a.com"]);
  });

  test("brackets without a destination, and links with no text, are plain text", () => {
    for (const text of ["[a] (u)", "[a][b]", "[](https://a.com)", "\\[a](u)"]) {
      expect(shape(text)).toBe(text);
    }
  });

  test("a table's | inside a link's destination is hidden with it, not a faint table mark", () => {
    expect(shape("| [a](https://x.com/a|b) |")).toBe("[|] <[>{link:a}<](https://x.com/a|b)> [|]");
  });

  test("links do not contain links: the innermost [ that closes makes the link", () => {
    expect(shape("[a [b](u) c](v)")).toBe("[a <[>{link:b}<](u)> c](v)");
  });
});

describe("internal links", () => {
  test("[[note]] shows the note's name; its [[ and ]] are link marks", () => {
    const link = {
      kind: "internal",
      from: 2,
      to: 8,
      text: { from: 4, to: 6 },
      destination: { from: 4, to: 6 },
      file: { from: 4, to: 6 },
      separators: [],
    };
    expect(describeLine("前面[[筆記]]後面")).toEqual({
      kind: "body",
      spans: [
        { from: 0, to: 2, role: "text", styles: [] },
        { from: 2, to: 4, role: "link-mark", styles: ["link"], link },
        { from: 4, to: 6, role: "text", styles: ["link"], link },
        { from: 6, to: 8, role: "link-mark", styles: ["link"], link },
        { from: 8, to: 10, role: "text", styles: [] },
      ],
    });
  });

  test("a link names its file without a heading, an alias or the \\ a table needs before |", () => {
    const fileOf = (text: string) => {
      const link = describeLine(text).spans.find((span) => span.link !== undefined)?.link;
      return link?.kind === "internal" ? text.slice(link.file.from, link.file.to) : undefined;
    };
    expect(fileOf("[[目錄/筆記]]")).toBe("目錄/筆記");
    expect(fileOf("[[筆記#標題]]")).toBe("筆記");
    expect(fileOf("[[筆記#標題#小節|別名]]")).toBe("筆記");
    expect(fileOf("| [[筆記\\|別名]] |")).toBe("筆記");
    expect(fileOf("[[#標題]]")).toBe("");
  });

  test("[[note|alias]] shows the alias; the note and | are link marks", () => {
    expect(shape("[[筆記|別名]]")).toBe("<[[筆記|>{link:別名}<]]>");
  });

  test("[[note#heading]] shows the note and heading; its # is a link separator", () => {
    expect(shape("[[筆記#標題]]")).toBe("<[[>{link:筆記}<<#>>{link:標題}<]]>");
    expect(shape("[[筆記#標題#小節]]")).toBe("<[[>{link:筆記}<<#>>{link:標題}<<#>>{link:小節}<]]>");
    expect(shape("[[筆記#標題|別名]]")).toBe("<[[筆記#標題|>{link:別名}<]]>");
  });

  test("[[#heading]] in the same note shows only the heading", () => {
    expect(shape("[[#標題]]")).toBe("<[[#>{link:標題}<]]>");
  });
});

describe("internal links, plain text and parsing order", () => {
  test("an embed ![[ ]] of a note, an unclosed [[, and [[ ]] that shows nothing are plain text", () => {
    for (const text of [
      "![[筆記]]",
      "[[筆記]",
      "[[筆記",
      "[[]]",
      "[[#]]",
      "[[筆記|]]",
      "[[a[b]]",
    ]) {
      expect(shape(text)).toBe(text);
    }
  });

  test("nothing inside [[ ]] is parsed; emphasis around it still pairs", () => {
    expect(shape("[[*a* https://b.com]]")).toBe("<[[>{link:*a* https://b.com}<]]>");
    expect(shape("**[[筆記]]**")).toBe("[**]<[[>{strong+link:筆記}<]]>[**]");
    expect(shape("`[[筆記]]`")).toBe("[`]{code:[[筆記]]}[`]");
  });

  test("an external link does not contain an internal one", () => {
    expect(shape("[a [[b]] c](u)")).toBe("[a <[[>{link:b}<]]> c](u)");
  });

  test("a table's | inside an internal link's source is hidden with it", () => {
    expect(shape("| [[筆記|別名]] |")).toBe("[|] <[[筆記|>{link:別名}<]]> [|]");
  });
});

describe("bare URLs", () => {
  test("http:// and https:// URLs are links, drawn in full, up to a space", () => {
    expect(shape("見 https://example.com/a?b=c#d 這裡")).toBe(
      "見 {link:https://example.com/a?b=c#d} 這裡",
    );
    expect(urls("http://a.com")).toEqual(["http://a.com"]);
    expect(urls("見https://a.com")).toEqual(["https://a.com"]);
  });

  test("trailing . , ) and full-width punctuation are not part of the URL", () => {
    expect(urls("https://a.com.")).toEqual(["https://a.com"]);
    expect(urls("https://a.com/x, 然後")).toEqual(["https://a.com/x"]);
    expect(urls("(見 https://a.com/x)")).toEqual(["https://a.com/x"]);
    expect(urls("https://zh.wikipedia.org/wiki/Foo_(bar)")).toEqual([
      "https://zh.wikipedia.org/wiki/Foo_(bar)",
    ]);
    expect(urls("網址是https://a.com/x。後面")).toEqual(["https://a.com/x"]);
    expect(urls("（https://a.com/x）")).toEqual(["https://a.com/x"]);
    expect(urls("https://zh.wikipedia.org/wiki/臺灣")).toEqual([
      "https://zh.wikipedia.org/wiki/臺灣",
    ]);
  });

  test("not a URL: no host, inside a word, inside code, or in a link's text or destination", () => {
    for (const text of ["https://", "xhttps://a.com", "`https://a.com`", "ftp://a.com"]) {
      expect(urls(text)).toEqual([]);
    }
    expect(urls("[見 https://a.com](https://b.com)")).toEqual(["https://b.com"]);
  });

  test("emphasis around a URL still pairs; * inside it does not", () => {
    expect(shape("**https://a.com**")).toBe("[**]{strong+link:https://a.com}[**]");
    expect(shape("https://a.com/*x*")).toBe("{link:https://a.com/*x}*");
  });
});

describe("any line with link syntax", () => {
  const linkyLine = fc
    .array(
      fc.oneof(
        fc.string({ unit: "grapheme", maxLength: 3 }),
        fc.constantFrom(
          "[",
          "]",
          "(",
          ")",
          "<",
          ">",
          '"',
          " ",
          "*",
          "`",
          "\\",
          "https://a.b",
          "。",
          "[[",
          "]]",
          "|",
          "#",
          "!",
        ),
      ),
      { maxLength: 12 },
    )
    .map((pieces) => pieces.join("").replaceAll(/[\r\n]/g, ""));

  test("is covered by its spans; a link's spans lie in it, its marks outside its text, its separators inside", () => {
    fc.assert(
      fc.property(linkyLine, (text) => {
        let next = 0;
        for (const span of describeLine(text).spans) {
          expect(span.from).toBe(next);
          expect(span.to).toBeGreaterThan(span.from);
          next = span.to;
          const { link } = span;
          if (link === undefined) continue;
          expect(span.from >= link.from && span.to <= link.to).toBe(true);
          const inText = span.from >= link.text.from && span.to <= link.text.to;
          expect(span.role === "link-mark").toBe(!inText);
          expect(span.role !== "link-separator" || text.slice(span.from, span.to) === "#").toBe(
            true,
          );
          expect(link.text.to).toBeGreaterThan(link.text.from);
        }
        expect(next).toBe(text.length);
      }),
    );
  });
});
