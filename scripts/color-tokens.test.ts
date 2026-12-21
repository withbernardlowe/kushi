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

describe("tokens.css", () => {
  /** The custom properties declared in the block that starts at `opening`. */
  const declarations = (tokens: string, opening: string): Map<string, string> => {
    const start = tokens.indexOf(opening);
    expect(start, `tokens.css has no block starting with ${opening}`).toBeGreaterThan(-1);
    const block = tokens.slice(start, tokens.indexOf("}", start));
    return new Map(
      [...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name = "", value = ""]) => [
        name,
        value.trim(),
      ]),
    );
  };

  test("the system dark block matches the [data-theme=dark] block", () => {
    const tokens = readTokensCss();
    expect(declarations(tokens, ':root:not([data-theme="light"]) {')).toEqual(
      declarations(tokens, '[data-theme="dark"] {'),
    );
  });

  test("links use the accent in both themes", () => {
    const tokens = readTokensCss();
    expect(colorToken(tokens, "light", "link")).toBe("var(--accent)");
    expect(colorToken(tokens, "dark", "link")).toBe("var(--accent)");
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

  test("the server's own pages (apps/server/src/auth/pages.ts) copy tokens.css exactly", () => {
    const pages = readFileSync("apps/server/src/auth/pages.ts", "utf8");
    const tokens = readTokensCss();
    /** A colour token's value, following `var(--other)` within the theme. */
    const resolved = (theme: "light" | "dark", name: string): string => {
      const value = colorToken(tokens, theme, name);
      const other = /^var\(--([\w-]+)\)$/.exec(value)?.[1];
      return other === undefined ? value : resolved(theme, other);
    };
    const declared = [...pages.matchAll(/^\s*--([\w-]+):\s*([^;]+);/gm)].map(
      ([, name = "", value = ""]) => [name, value] as const,
    );
    /** What tokens.css says the copy should be: `light-dark(light, dark)` for a colour. */
    const expected = ([name, value]: readonly [string, string]) =>
      [
        name,
        value.startsWith("light-dark(")
          ? `light-dark(${resolved("light", name)}, ${resolved("dark", name)})`
          : new RegExp(`--${name}:\\s*([^;]+);`).exec(tokens)?.[1]?.trim(),
      ] as const;

    expect(declared.length).toBeGreaterThan(0);
    expect(
      declared,
      "the custom properties in apps/server/src/auth/pages.ts must match tokens.css",
    ).toEqual(declared.map(expected));
  });

  test("the editor's browser tests (apps/web/src/editor/view/testing.ts) copy the light tokens", () => {
    const testing = readFileSync("apps/web/src/editor/view/testing.ts", "utf8");
    const tokens = readTokensCss();
    const declared = [...testing.matchAll(/^\s*"--([\w-]+)":\s*"([^"]+)",/gm)].map(
      ([, name = "", value = ""]) => [name, value] as const,
    );
    const light = tokens.slice(
      tokens.indexOf('[data-theme="light"] {'),
      tokens.indexOf("}", tokens.indexOf('[data-theme="light"] {')),
    );
    /**
     * What tokens.css says the copy should be: the light colour, or the
     * value as declared, a font stack standing for its generic family alone.
     */
    const expected = ([name]: readonly [string, string]) => {
      const pattern = new RegExp(`--${name}:\\s*([^;]+);`);
      const value = (pattern.exec(light) ?? pattern.exec(tokens))?.[1]?.trim() ?? "";
      const simplified = value
        .replaceAll("var(--font-sans)", "sans-serif")
        .replaceAll("var(--font-mono)", "monospace");
      return [
        name,
        simplified.includes('"') ? simplified.split(",").at(-1)?.trim() : simplified,
      ] as const;
    };

    expect(declared.length).toBeGreaterThan(0);
    expect(
      declared,
      "the tokens in apps/web/src/editor/view/testing.ts must match the light tokens in tokens.css",
    ).toEqual(declared.map(expected));
  });
});
