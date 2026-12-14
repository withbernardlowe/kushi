/**
 * How a name is compared with another, or with what is typed: NFKC, so
 * full-width and half-width letters and digits are the same, and without
 * case. No conversion between traditional and simplified Chinese, no word
 * breaking.
 */
export const matchKey = (text: string): string => text.normalize("NFKC").toLowerCase();
