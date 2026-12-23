// The code (編號) of a problem marker (問題標記): what the person hands to an
// agent, and `pnpm diagnostics` looks up. Imports nothing, so that the
// command can run it in plain Node.

declare const markerCodeBrand: unique symbol;

/** A marker's code, such as `K7M-3QX`. */
export type MarkerCode = string & { readonly [markerCodeBrand]: true };

/** Without the characters taken for one another: 0 and O, 1, I and L, 2 and Z, 5 and S, 8 and B. */
const CHARACTERS = "346789ACDEFGHJKMNPQRTVWXY";
const HALF = 3;

/** How many random bytes a code is made of (`markerCodeOf`). */
export const MARKER_CODE_BYTES = 2 * HALF;

const FORMAT = new RegExp(`^[${CHARACTERS}]{${HALF}}-[${CHARACTERS}]{${HALF}}$`);

const isMarkerCode = (raw: string): raw is MarkerCode => FORMAT.test(raw);

/** `raw` as a marker's code, however it is typed: in small letters, or without its `-`. */
export const parseMarkerCode = (raw: unknown): MarkerCode | undefined => {
  if (typeof raw !== "string") return undefined;
  const typed = raw.replaceAll(/[\s-]/g, "").toUpperCase();
  const code = `${typed.slice(0, HALF)}-${typed.slice(HALF)}`;
  return isMarkerCode(code) ? code : undefined;
};

/** The code made of `random`, `MARKER_CODE_BYTES` random bytes. */
export const markerCodeOf = (random: ArrayLike<number>): MarkerCode | undefined =>
  parseMarkerCode(Array.from(random, (byte) => CHARACTERS[byte % CHARACTERS.length]).join(""));
