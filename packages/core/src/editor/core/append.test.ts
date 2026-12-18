import { describe, expect, test } from "vitest";
import { panic } from "../../lib/result/index.ts";
import { appendToSection, type Heading, parseHeading } from "./index.ts";

const heading = (raw: string): Heading => {
  const parsed = parseHeading(raw);
  return parsed._tag === "Ok" ? parsed.value : panic(`not a heading: ${raw}`);
};

const appended = (original: string | undefined, raw: string | undefined, text: string) =>
  appendToSection(original, raw === undefined ? undefined : heading(raw), text);

describe("appendToSection", () => {
  test("creates a note of the heading and the text when there is none", () => {
    expect(appended(undefined, "# records", "- one")).toMatchObject({
      text: "# records\n- one\n",
      created: true,
      headingAdded: true,
    });
    expect(appended(undefined, undefined, "- one\n")).toMatchObject({
      text: "- one\n",
      created: true,
      headingAdded: false,
    });
  });

  test("appends after the section's last line that is not blank, before the next heading", () => {
    const note = "# records\n- one\n\n## sub\n- two\n\n\n# later\n- three\n";
    expect(appended(note, "# records", "- new")).toMatchObject({
      text: "# records\n- one\n\n## sub\n- two\n- new\n\n\n# later\n- three\n",
      created: false,
      headingAdded: false,
    });
  });

  test("ends the section at a heading of the same level or higher, not a lower one", () => {
    const note = "## a\nx\n### b\ny\n# c\nz\n";
    expect(appended(note, "## a", "new").text).toBe("## a\nx\n### b\ny\nnew\n# c\nz\n");
  });

  test("matches the heading's level and text exactly, but not the spaces around it", () => {
    const note = "# Records\nA\n## records\nB\n#   records  \nC\n# records\nD\n";
    expect(appended(note, "  # records ", "new").text).toBe(
      "# Records\nA\n## records\nB\n#   records  \nC\nnew\n# records\nD\n",
    );
  });

  test("appends at the end of the section the note ends in, without a final line break", () => {
    expect(appended("# records\n- one", "# records", "- new").text).toBe(
      "# records\n- one\n- new\n",
    );
  });

  test("adds a blank line, the heading and the text at the end when the heading is missing", () => {
    expect(appended("# other\nx\n", "## records", "- new")).toMatchObject({
      text: "# other\nx\n\n## records\n- new\n",
      created: false,
      headingAdded: true,
    });
    expect(appended("x", "# records", "- new").text).toBe("x\n\n# records\n- new\n");
    expect(appended("x\n\n", "# records", "- new").text).toBe("x\n\n# records\n- new\n");
    expect(appended("", "# records", "- new").text).toBe("# records\n- new\n");
  });

  test("appends at the very end of the note when no heading is given", () => {
    expect(appended("x\n", undefined, "- new").text).toBe("x\n- new\n");
    expect(appended("x", undefined, "- new").text).toBe("x\n- new\n");
    expect(appended("", undefined, "- new").text).toBe("- new\n");
  });

  test("does not take a heading in a code block or the frontmatter for the one asked", () => {
    const note = "---\n# records\n---\n```\n# records\n```\nx\n# records\ny\n";
    expect(appended(note, "# records", "new").text).toBe(
      "---\n# records\n---\n```\n# records\n```\nx\n# records\ny\nnew\n",
    );
  });

  test("does not end the section at a heading in a code block", () => {
    const note = "## records\n```\n# not a heading\n```\n# later\n";
    expect(appended(note, "## records", "new").text).toBe(
      "## records\n```\n# not a heading\n```\nnew\n# later\n",
    );
  });

  test("writes the note's CRLF line endings, in the text too", () => {
    expect(appended("# records\r\na\r\n# b\r\n", "# records", "x\ny").text).toBe(
      "# records\r\na\r\nx\r\ny\r\n# b\r\n",
    );
    expect(appended("a\r\n", "# records", "x").text).toBe("a\r\n\r\n# records\r\nx\r\n");
    expect(appended("a\n", undefined, "x\r\ny").text).toBe("a\nx\ny\n");
  });
});

describe("parseHeading", () => {
  test("reads `#` to `######`, a space, then text", () => {
    expect(parseHeading(" ### 紀錄 ")).toEqual({ _tag: "Ok", value: { level: 3, text: "紀錄" } });
    for (const invalid of ["# #", "records", "#records", "####### records", "# ", "# a\nb", ""]) {
      expect(parseHeading(invalid)._tag).toBe("Err");
    }
  });
});
