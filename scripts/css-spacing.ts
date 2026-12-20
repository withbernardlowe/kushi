// Spacing in the app's styles comes from the space-1…space-5 tokens
// (docs/design-system.md, 間距與版面); css-spacing.test.ts fails on a px value.

/** A spacing declaration written in px, and the line it starts on. */
export type PxSpacing = { readonly line: number; readonly declaration: string };

const COMMENT = /\/\*[\s\S]*?\*\//g;
const SPACING_DECLARATION =
  /(?<=^|[;{])\s*(?<property>(?:gap|row-gap|column-gap|margin|padding|inset)(?:-[a-z-]+)?)\s*:\s*(?<value>[^;{}]*)/dgm;
/** The comment that lets a px through: `/* allow-px: <why> *\/`, ending on the line or the one above. */
const ALLOW_PX = /allow-px:\s*\S/;

const lineAt = (text: string, offset: number): number => text.slice(0, offset).split("\n").length;

/** The spacing declarations (`gap`, `margin*`, `padding*`, `inset*`…) in `css` whose value has a px length. */
export const pxSpacing = (css: string): PxSpacing[] => {
  const allowedLines = new Set<number>();
  for (const comment of css.matchAll(COMMENT)) {
    if (!ALLOW_PX.test(comment[0].slice(2, -2))) continue;
    const end = lineAt(css, comment.index + comment[0].length);
    allowedLines.add(end);
    // A comment on a line of its own also covers the declaration below it.
    const lineStart = css.lastIndexOf("\n", comment.index) + 1;
    if (css.slice(lineStart, comment.index).trim() === "") allowedLines.add(end + 1);
  }
  // Blank out comments, keeping newlines so offsets and lines still match `css`.
  const code = css.replace(COMMENT, (comment) => comment.replace(/[^\n]/g, " "));
  return [...code.matchAll(SPACING_DECLARATION)].flatMap((match) => {
    const { property = "", value = "" } = match.groups ?? {};
    const line = lineAt(code, match.indices?.groups?.["property"]?.[0] ?? match.index);
    if (!/\dpx\b/.test(value) || allowedLines.has(line)) return [];
    return [{ line, declaration: `${property}: ${value.trim().replace(/\s+/g, " ")}` }];
  });
};
