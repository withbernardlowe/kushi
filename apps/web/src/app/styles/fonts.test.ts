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

/**
 * Each style `family` offers `weight` in, such as "normal". A variable face
 * covers a range ("100 900"), a static one a single weight.
 */
const stylesAt = (family: string, weight: number): Set<string> => {
  const styles = new Set<string>();
  for (const face of document.fonts) {
    if (face.family.replaceAll('"', "") !== family) continue;
    const [low = Number.NaN, high = low] = face.weight.split(" ").map(Number);
    if (low <= weight && weight <= high) styles.add(face.style);
  }
  return styles;
};

// Note body 350, note headings and bold 700; the interface 400 and 600.
const WEIGHTS = [350, 400, 600, 700];

test.each(["--font-sans", "--font-serif", "--font-mono"])(
  "every family in %s ships with the app, upright, in each weight the app uses",
  (token) => {
    const families = familiesOf(token);
    expect(families.length).toBeGreaterThan(0);
    for (const family of families) {
      for (const weight of WEIGHTS) {
        expect({ family, weight, styles: [...stylesAt(family, weight)].toSorted() }).toEqual({
          family,
          weight,
          styles: ["normal"],
        });
      }
    }
  },
);

// *em* is a dotted underline, never italic (see design-system.md), so no
// italic face is downloaded, and no kai face either.
test("the app ships no italic face and no kai face", () => {
  const faces = [...document.fonts].map((face) => ({
    family: face.family.replaceAll('"', ""),
    style: face.style,
  }));
  expect(faces.filter(({ style }) => style !== "normal")).toEqual([]);
  expect(faces.filter(({ family }) => family.startsWith("LXGW"))).toEqual([]);
});

test("the tokens name no kai family", () => {
  expect(familiesOf("--font-kai")).toEqual([]);
});

test("Chinese falls back from traditional to simplified to Japanese in every token", () => {
  const cjk = (token: string) => familiesOf(token).filter((family) => family.startsWith("Noto"));
  expect(cjk("--font-sans")).toEqual([
    "Noto Sans TC Variable",
    "Noto Sans SC Variable",
    "Noto Sans JP Variable",
  ]);
  expect(cjk("--font-serif")).toEqual([
    "Noto Serif TC Variable",
    "Noto Serif SC Variable",
    "Noto Serif JP Variable",
  ]);
  expect(cjk("--font-mono")).toEqual([
    "Noto Sans TC Variable",
    "Noto Sans SC Variable",
    "Noto Sans JP Variable",
  ]);
});

// — ‘ ’ “ ” …, shared by Chinese and English, drawn with the Chinese face.
const SHARED_PUNCTUATION = "U+2014, U+2018-2019, U+201C-201D, U+2026";

test.each([
  ["--font-sans", "Kushi CJK Punct Sans"],
  ["--font-serif", "Kushi CJK Punct Serif"],
])(
  "%s starts with %s, a Chinese face for the punctuation Chinese shares with English",
  (token, alias) => {
    expect(familiesOf(token)[0]).toBe(alias);
    const faces = [...document.fonts].filter((face) => face.family.replaceAll('"', "") === alias);
    expect(faces.map((face) => face.unicodeRange)).toEqual([SHARED_PUNCTUATION]);
  },
);

test("font-mono keeps its own punctuation, so code stays monospaced", () => {
  expect(familiesOf("--font-mono")[0]).toBe("JetBrains Mono Variable");
});
