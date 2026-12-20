import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { pxSpacing } from "./css-spacing.ts";

describe("pxSpacing", () => {
  test("finds a spacing property written in px, with its line", () => {
    const css = `.a {\n  color: red;\n  gap: 2px;\n}\n`;
    expect(pxSpacing(css)).toEqual([{ line: 3, declaration: "gap: 2px" }]);
  });

  test("checks gap, margin*, padding* and inset*, nested or not, but not other properties", () => {
    const css = [
      ".a {",
      "  margin: 3px 0 0;",
      "  & b {",
      "    padding-block: calc(var(--space-1) - 1px);",
      "    inset-inline-start: -1px;",
      "    column-gap: 4px; row-gap: 1px;",
      "  }",
      "  inline-size: 16px;",
      "  border: 1px solid;",
      "  scroll-margin: 4px;",
      "}",
    ].join("\n");
    expect(pxSpacing(css)).toEqual([
      { line: 2, declaration: "margin: 3px 0 0" },
      { line: 4, declaration: "padding-block: calc(var(--space-1) - 1px)" },
      { line: 5, declaration: "inset-inline-start: -1px" },
      { line: 6, declaration: "column-gap: 4px" },
      { line: 6, declaration: "row-gap: 1px" },
    ]);
  });

  test("leaves 0, tokens and other units alone", () => {
    const css = ".a { margin: 0; gap: var(--space-2); padding: 0.5em 1rem; inset: 50%; }";
    expect(pxSpacing(css)).toEqual([]);
  });

  test("ignores px in comments", () => {
    const css = ".a {\n  /* gap: 2px; was too tight */\n  gap: var(--space-1);\n}";
    expect(pxSpacing(css)).toEqual([]);
  });

  test("lets a px through when an allow-px comment with a reason ends on its line or the one above", () => {
    const css = [
      ".a {",
      "  /* allow-px: centred on the first 20px line of ui-body. */",
      "  margin-block-start: 2px;",
      "  padding: 1px; /* allow-px: the 1px border */",
      "  /* allow-px: */",
      "  gap: 2px;",
      "}",
    ].join("\n");
    expect(pxSpacing(css)).toEqual([{ line: 6, declaration: "gap: 2px" }]);
  });

  test("an allow-px comment after a declaration lets only that line through", () => {
    const css = ".a {\n  padding: 1px; /* allow-px: the 1px border */\n  gap: 2px;\n}";
    expect(pxSpacing(css)).toEqual([{ line: 3, declaration: "gap: 2px" }]);
  });

  test("writes a value that spans lines on one line", () => {
    const css = ".a {\n  margin:\n    var(--space-1)\n    2px;\n}";
    expect(pxSpacing(css)).toEqual([{ line: 2, declaration: "margin: var(--space-1) 2px" }]);
  });
});

const STYLES = "apps/web/src/app/styles";

// tokens.css defines the tokens themselves in px.
test(`spacing in ${STYLES} uses the space tokens, not px`, () => {
  const found = readdirSync(STYLES)
    .filter((file) => file.endsWith(".css") && file !== "tokens.css")
    .flatMap((file) =>
      pxSpacing(readFileSync(`${STYLES}/${file}`, "utf8")).map(
        ({ line, declaration }) => `${STYLES}/${file}:${line}  ${declaration}`,
      ),
    );
  expect(
    found,
    "Spacing is var(--space-1)…var(--space-5) (4, 8, 12, 16, 24px; docs/design-system.md 間距與版面), not px. When a px is deliberate (optical alignment, making up for a 1px border), say why in a comment that ends on the declaration's line or the line above: /* allow-px: <why> */",
  ).toEqual([]);
});
