import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { colorToken, readTokensCss } from "./color-tokens.ts";

const css = `
:root,
[data-theme="light"] {
  color-scheme: light;
  --paper: #f6f5f2;
  --paper-sunk: #eceae6;
  --ink: #2b2a27;
}

[data-theme="dark"] {
  color-scheme: dark;
  --paper: #17181b;
}
`;

describe("colorToken", () => {
  test("reads a token from the light or the dark theme", () => {
    expect(colorToken(css, "light", "paper")).toBe("#f6f5f2");
    expect(colorToken(css, "light", "ink")).toBe("#2b2a27");
    expect(colorToken(css, "dark", "paper")).toBe("#17181b");
  });

  test("fails loudly when the token is not in that theme", () => {
    expect(() => colorToken(css, "dark", "ink")).toThrow(
      'No --ink in the [data-theme="dark"] block',
    );
  });
});

// Files that cannot use CSS variables copy the colours, so check they still match.
describe("copies of the design tokens", () => {
  test("apps/web/public/icon.svg uses the light paper and ink", () => {
    const svg = readFileSync("apps/web/public/icon.svg", "utf8");
    const tokens = readTokensCss();
    const colours = new Set(svg.match(/#[0-9a-f]{6}/gi));
    expect(
      colours,
      "apps/web/public/icon.svg must use only paper and ink from tokens.css; after changing it, re-export apps/web/public/*.png",
    ).toEqual(new Set([colorToken(tokens, "light", "paper"), colorToken(tokens, "light", "ink")]));
  });
});
