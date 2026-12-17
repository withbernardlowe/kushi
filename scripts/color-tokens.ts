// Reads colours from apps/web/src/app/styles/tokens.css for the places that cannot use
// CSS variables: the web app manifest and the theme-color meta tags
// (apps/web/vite.config.ts), and the icon (checked by color-tokens.test.ts).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export type Theme = "light" | "dark";

const TOKENS_CSS = fileURLToPath(new URL("../apps/web/src/app/styles/tokens.css", import.meta.url));

export const readTokensCss = (): string => readFileSync(TOKENS_CSS, "utf8");

/** The value of `--<name>` in the `[data-theme="<theme>"]` block of tokens.css. */
export const colorToken = (css: string, theme: Theme, name: string): string => {
  const selector = `[data-theme="${theme}"]`;
  const start = css.indexOf(`${selector} {`);
  const block = start === -1 ? "" : css.slice(start, css.indexOf("}", start));
  const value = new RegExp(`--${name}:\\s*([^;]+);`).exec(block)?.[1];
  if (value === undefined) throw new Error(`No --${name} in the ${selector} block of tokens.css`);
  return value.trim();
};
