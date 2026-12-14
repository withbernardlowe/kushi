import { describe, expect, test } from "vitest";
import { describeLine, embedsOf } from "./index.ts";

/**
 * The line as a compact string: embeds in angle brackets with a `!`, inline
 * marks in square brackets, styled text in braces, plain text as it is.
 */
const shape = (text: string): string =>
  describeLine(text)
    .spans.map((span) => {
      const raw = text.slice(span.from, span.to);
      if (span.embed !== undefined) return `<!${raw}>`;
      if (span.role === "mark") return `[${raw}]`;
      return span.styles.length === 0 ? raw : `{${span.styles.join("+")}:${raw}}`;
    })
    .join("");

/** What each embed of the line points to, as written. */
const targets = (text: string): string[] =>
  embedsOf(describeLine(text)).map((embed) => embed.target);

describe("embeds in a line's description", () => {
  test("![[a.png]] is an embed: one faint mark over its whole source", () => {
    const embed = {
      kind: "embed",
      syntax: "wiki",
      from: 0,
      to: 10,
      destination: { from: 3, to: 8 },
      target: "a.png",
    };
    expect(describeLine("![[a.png]]x")).toEqual({
      kind: "body",
      spans: [
        { from: 0, to: 10, role: "mark", styles: [], embed },
        { from: 10, to: 11, role: "text", styles: [] },
      ],
    });
  });

  test.each(["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "PNG", "Jpg"])(
    "an image with the extension .%s is an embed",
    (extension) => {
      expect(targets(`![[圖.${extension}]]`)).toEqual([`圖.${extension}`]);
    },
  );

  test("![[ ]] of a note, a PDF or a file without an extension is plain text", () => {
    for (const text of ["![[某筆記]]", "![[x.pdf]]", "![[某筆記.md]]", "![[png]]", "![[.png]]"]) {
      expect(shape(text)).toBe(text);
    }
  });

  test("an embed without its ]] on the line is plain text (ADR 0005)", () => {
    for (const text of ["![[a.png", "![[a.png]", "![[a.pn", "![[a[b].png]]"]) {
      expect(shape(text)).toBe(text);
    }
  });

  test("the target leaves out what follows a | or a #", () => {
    expect(targets("![[附件/a.png|300]]")).toEqual(["附件/a.png"]);
    expect(targets("![[a.png#標題]]")).toEqual(["a.png"]);
  });

  test("an embed among text keeps the text around it as it is", () => {
    expect(shape("看這張 ![[a.png]] 很美")).toBe("看這張 <!![[a.png]]> 很美");
    expect(shape("**![[a.png]]**")).toBe("[**]<!![[a.png]]>[**]");
    expect(shape("`![[a.png]]`")).toBe("[`]{code:![[a.png]]}[`]");
  });

  test("several embeds on one line, in the order they are written", () => {
    expect(targets("![[b.png]] ![[a.png]]![[c.gif]]")).toEqual(["b.png", "a.png", "c.gif"]);
  });

  test("a table's | inside an embed is part of the embed", () => {
    expect(shape("| ![[a.png|300]] |")).toBe("[|] <!![[a.png|300]]> [|]");
  });
});

describe("a line of embeds only", () => {
  test.each(["![[a.png]]", "  ![[a.png]] ", "![[a.png]] ![[b.png]]", "\t![[a.png]]![[b.png]]"])(
    "%j holds embeds and whitespace only",
    (text) => {
      expect(describeLine(text).embedOnly).toBe(true);
    },
  );

  test.each([
    "看 ![[a.png]]",
    "![[a.png]]。",
    "- ![[a.png]]",
    "> ![[a.png]]",
    "# ![[a.png]]",
    "![[x.pdf]]",
    "文字",
  ])("%j holds something else too", (text) => {
    expect(describeLine(text).embedOnly).toBeUndefined();
  });
});

describe("an embed's size", () => {
  const sizes = (text: string) => embedsOf(describeLine(text)).map((embed) => embed.size);

  test("|300 sets the width, |300x200 the width and the height", () => {
    expect(sizes("![[a.png|300]] ![[b.png|300x200]] ![[c.png]]")).toEqual([
      { width: 300 },
      { width: 300, height: 200 },
      undefined,
    ]);
  });

  test("other text after the | is no size, and the embed stays an embed", () => {
    for (const text of [
      "![[a.png|abc]]",
      "![[a.png|300px]]",
      "![[a.png|x200]]",
      "![[a.png|300x]]",
      "![[a.png|300X200]]",
      "![[a.png| 300]]",
      "![[a.png|0]]",
      "![[a.png|300x0]]",
      "![[a.png|]]",
    ]) {
      expect(sizes(text), text).toEqual([undefined]);
    }
  });

  test("a size after a heading counts too", () => {
    expect(sizes("![[a.png#標題|120]]")).toEqual([{ width: 120 }]);
  });
});
