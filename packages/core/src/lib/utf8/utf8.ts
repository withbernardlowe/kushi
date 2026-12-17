import { err, ok, type Result } from "../result/index.ts";

// UTF-8 by hand, for layers without TextEncoder and TextDecoder in their types
// (lib/, core/, editor/core/ are compiled without the DOM).

/**
 * The UTF-8 bytes of `text`. A lone surrogate, which no file Kushi reads can
 * hold, becomes U+FFFD as TextEncoder makes it.
 */
export const encodeUtf8 = (text: string): Uint8Array<ArrayBuffer> => {
  const out: number[] = [];
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const point = code >= 0xd800 && code <= 0xdfff ? 0xfffd : code;
    if (point < 0x80) out.push(point);
    else if (point < 0x800) out.push(0xc0 | (point >> 6), 0x80 | (point & 0x3f));
    else if (point < 0x10000)
      out.push(0xe0 | (point >> 12), 0x80 | ((point >> 6) & 0x3f), 0x80 | (point & 0x3f));
    else
      out.push(
        0xf0 | (point >> 18),
        0x80 | ((point >> 12) & 0x3f),
        0x80 | ((point >> 6) & 0x3f),
        0x80 | (point & 0x3f),
      );
  }
  return new Uint8Array(out);
};

/** How many bytes follow a lead byte, and the smallest code point that length may carry. */
const sequenceOf = (lead: number): { readonly length: number; readonly min: number } | undefined =>
  lead < 0x80
    ? { length: 0, min: 0 }
    : lead >= 0xc2 && lead < 0xe0
      ? { length: 1, min: 0x80 }
      : lead >= 0xe0 && lead < 0xf0
        ? { length: 2, min: 0x800 }
        : lead >= 0xf0 && lead < 0xf5
          ? { length: 3, min: 0x10000 }
          : undefined;

/** Bytes that are not well-formed UTF-8; `at` is where the first bad sequence starts. */
export class InvalidUtf8 {
  readonly _tag = "InvalidUtf8";
  constructor(readonly at: number) {}
}

/**
 * The text `bytes` hold, or InvalidUtf8 when they are not well-formed UTF-8
 * (TextDecoder's `fatal`). A BOM stays as U+FEFF, so the text maps back to
 * the same bytes.
 */
export const decodeUtf8 = (bytes: Uint8Array): Result<string, InvalidUtf8> => {
  const points: number[] = [];
  let at = 0;
  while (at < bytes.length) {
    const lead = bytes[at] ?? 0;
    const sequence = sequenceOf(lead);
    // A byte that cannot lead, or a sequence cut short by the end.
    if (sequence === undefined || at + sequence.length >= bytes.length)
      return err(new InvalidUtf8(at));
    let point = sequence.length === 0 ? lead : lead & (0x3f >> sequence.length);
    for (let i = 1; i <= sequence.length; i += 1) {
      const next = bytes[at + i] ?? 0;
      if ((next & 0xc0) !== 0x80) return err(new InvalidUtf8(at));
      point = (point << 6) | (next & 0x3f);
    }
    // Overlong, a surrogate, or past the last code point.
    if (point < sequence.min || (point >= 0xd800 && point <= 0xdfff) || point > 0x10ffff)
      return err(new InvalidUtf8(at));
    points.push(point);
    at += sequence.length + 1;
  }
  let text = "";
  // In chunks, so a large file does not pass too many arguments at once.
  for (let i = 0; i < points.length; i += 0x2000)
    text += String.fromCodePoint(...points.slice(i, i + 0x2000));
  return ok(text);
};
