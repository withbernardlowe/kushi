import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { panic } from "../../lib/result/index.ts";
import { appendToSection, type Heading, parseHeading } from "./index.ts";

/**
 * A piece of a note, and what it is: a real heading, or lines that hold no
 * heading of their own (body text, blank lines, a code block or frontmatter
 * with a fake heading inside).
 */
type Piece =
  | { readonly kind: "heading"; readonly level: number; readonly text: string }
  | { readonly kind: "lines"; readonly lines: readonly string[] };

const HEADING_TEXTS = ["records", "Records", "紀錄", "a b"] as const;

const headingText = fc.constantFrom(...HEADING_TEXTS);
const level = fc.integer({ min: 1, max: 3 });

/** Body text: any Unicode, but never a heading, a fence, a frontmatter line, or a line break. */
const bodyLine = fc
  .string({ unit: "grapheme", maxLength: 8 })
  .map((text) => text.replace(/[\r\n]/g, ""))
  .map((text) => (/^[ \t]*[#`~\-.]/.test(text) ? `x${text}` : text));

const blankLine = fc.constantFrom("", " ", "\t ");

const realHeading = fc
  .tuple(level, headingText, fc.constantFrom("", "  ", " ##"))
  .map(([lvl, text, tail]): Piece => ({ kind: "heading", level: lvl, text: text + tail }));

const codeBlock = fc.tuple(level, headingText).map(([lvl, text]): Piece => ({
  kind: "lines",
  lines: ["```", `${"#".repeat(lvl)} ${text}`, "```"],
}));

const piece: fc.Arbitrary<Piece> = fc.oneof(
  realHeading,
  codeBlock,
  bodyLine.map((line): Piece => ({ kind: "lines", lines: [line] })),
  blankLine.map((line): Piece => ({ kind: "lines", lines: [line] })),
);

const frontmatter = fc.option(
  headingText.map((text): Piece => ({ kind: "lines", lines: ["---", `# ${text}`, "---"] })),
  { nil: undefined },
);

/** A note built from pieces, with where each real heading starts and ends. */
type BuiltNote = {
  readonly text: string;
  readonly headings: readonly { level: number; text: string; from: number; to: number }[];
};

const note: fc.Arbitrary<BuiltNote> = fc
  .tuple(
    frontmatter,
    fc.array(piece, { maxLength: 12 }),
    fc.constantFrom("\n", "\r\n"),
    fc.boolean(),
  )
  .map(([front, pieces, eol, finalBreak]) => {
    const lines: { text: string; heading?: { level: number; text: string } }[] = [];
    for (const each of front === undefined ? pieces : [front, ...pieces]) {
      if (each.kind === "heading") {
        lines.push({
          text: `${"#".repeat(each.level)} ${each.text}`,
          heading: { level: each.level, text: each.text.replace(/ ?#*$/, "").trim() },
        });
      } else {
        for (const line of each.lines) lines.push({ text: line });
      }
    }
    let text = "";
    const headings: BuiltNote["headings"][number][] = [];
    lines.forEach((line, index) => {
      const from = text.length;
      const last = index === lines.length - 1;
      text += line.text + (last && !finalBreak ? "" : eol);
      if (line.heading !== undefined) headings.push({ ...line.heading, from, to: text.length });
    });
    return { text, headings };
  });

const asked = fc.tuple(level, headingText).map(([lvl, text]): Heading => {
  const parsed = parseHeading(`${"#".repeat(lvl)} ${text}`);
  return parsed._tag === "Ok" ? parsed.value : panic(`not a heading: ${text}`);
});

/** Text to append: any Unicode, on one line or several. */
const appending = fc.string({ unit: "grapheme", maxLength: 12 });

/** Where `inserted` went into `original` to make `output`, if it went in at one place. */
const insertionOf = (original: string, output: string): { at: number; inserted: string }[] => {
  const length = output.length - original.length;
  const found = [];
  for (let at = 0; at <= original.length; at++) {
    if (output.startsWith(original.slice(0, at)) && output.endsWith(original.slice(at))) {
      found.push({ at, inserted: output.slice(at, at + length) });
    }
  }
  return found;
};

/** `text` as it should be appended: line breaks as `eol`, ending with one. */
const asAppended = (text: string, eol: string): string =>
  `${text.replace(/\r?\n$/, "")}\n`.replace(/\r?\n/g, eol);

const eolOf = (text: string) => (/^[^\n]*\r\n/.test(text) ? "\r\n" : "\n");

/** The first real heading of `built` that is `heading`, if any. */
const targetOf = (built: BuiltNote, heading: Heading): number =>
  built.headings.findIndex((each) => each.level === heading.level && each.text === heading.text);

describe("appendToSection, for any note", () => {
  test("inserts the text at one place: after the section's last line that is not blank", () => {
    fc.assert(
      fc.property(note, asked, appending, (built, heading, text) => {
        const target = targetOf(built, heading);
        fc.pre(target !== -1);
        const result = appendToSection(built.text, heading, text);
        const start = built.headings[target] ?? panic("no such heading");
        const next = built.headings.slice(target + 1).find((each) => each.level <= heading.level);
        const sectionTo = next?.from ?? built.text.length;
        const eol = eolOf(built.text);
        const inSection = insertionOf(built.text, result.text).some(
          ({ at, inserted }) =>
            at >= start.to &&
            at <= sectionTo &&
            /^[ \t\r\n]*$/.test(built.text.slice(at, sectionTo)) &&
            [asAppended(text, eol), eol + asAppended(text, eol)].includes(inserted),
        );
        expect({ inSection, headingAdded: result.headingAdded }).toEqual({
          inSection: true,
          headingAdded: false,
        });
      }),
    );
  });

  test("adds only a blank line, the heading and the text when the heading is missing", () => {
    fc.assert(
      fc.property(note, asked, appending, (built, heading, text) => {
        fc.pre(targetOf(built, heading) === -1);
        const result = appendToSection(built.text, heading, text);
        const eol = eolOf(built.text);
        const tail = `${"#".repeat(heading.level)} ${heading.text}${eol}${asAppended(text, eol)}`;
        const added = result.text.slice(built.text.length);
        expect({
          keepsNote: result.text.startsWith(built.text),
          endsWithTail: added.endsWith(tail),
          onlyBreaksBefore: /^(\r?\n)*$/.test(added.slice(0, added.length - tail.length)),
          headingAdded: result.headingAdded,
        }).toEqual({
          keepsNote: true,
          endsWithTail: true,
          onlyBreaksBefore: true,
          headingAdded: true,
        });
      }),
    );
  });

  test("appends at the end of the note when no heading is given", () => {
    fc.assert(
      fc.property(note, appending, (built, text) => {
        const result = appendToSection(built.text, undefined, text);
        const eol = eolOf(built.text);
        const lineBreak = built.text === "" || built.text.endsWith("\n") ? "" : eol;
        expect(result.text).toBe(built.text + lineBreak + asAppended(text, eol));
      }),
    );
  });
});
