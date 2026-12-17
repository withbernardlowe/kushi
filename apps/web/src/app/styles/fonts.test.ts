import { expect, test } from "vitest";
import "./tokens.css";
import "./fonts.css";

const GENERIC = new Set(["sans-serif", "serif", "monospace"]);

/** The named families in a font-family token, generic fallbacks left out. */
const familiesOf = (token: string): string[] =>
  getComputedStyle(document.documentElement)
    .getPropertyValue(token)
    .split(",")
    .map((family) => family.trim().replaceAll('"', ""))
    .filter((family) => family !== "" && !GENERIC.has(family));

/** Each weight and style the app's faces offer for `family`, as "300 italic". */
const facesOf = (family: string): Set<string> => {
  const faces = new Set<string>();
  for (const face of document.fonts) {
    if (face.family.replaceAll('"', "") === family) faces.add(`${face.weight} ${face.style}`);
  }
  return faces;
};

// Body text is 300 (400 on low-resolution screens), bold and headings 600.
const WEIGHTS = ["300", "400", "600"];
// Chinese has no italic: CJK families come upright only (see design-system.md).
const HAS_ITALIC = new Set(["IBM Plex Sans", "Source Serif 4"]);

test.each(["--font-sans", "--font-serif", "--font-mono"])(
  "every family in %s ships with the app, in each weight and style the editor uses",
  (token) => {
    const families = familiesOf(token);
    expect(families.length).toBeGreaterThan(0);
    for (const family of families) {
      const styles = HAS_ITALIC.has(family) ? ["normal", "italic"] : ["normal"];
      const expected = WEIGHTS.flatMap((weight) => styles.map((style) => `${weight} ${style}`));
      expect({ family, faces: [...facesOf(family)].toSorted() }).toEqual({
        family,
        faces: expected.toSorted(),
      });
    }
  },
);
