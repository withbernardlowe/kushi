import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { ok } from "../result/index.ts";
import { decodeUtf8, encodeUtf8 } from "./index.ts";

const bytes = (...values: number[]) => new Uint8Array(values);

describe("encodeUtf8", () => {
  test.each([
    ["nothing", "", bytes()],
    ["ASCII", "a\r\n", bytes(0x61, 0x0d, 0x0a)],
    ["two-byte characters", "é", bytes(0xc3, 0xa9)],
    ["Chinese", "中", bytes(0xe4, 0xb8, 0xad)],
    ["a byte order mark", "﻿", bytes(0xef, 0xbb, 0xbf)],
    ["characters outside the BMP", "👩", bytes(0xf0, 0x9f, 0x91, 0xa9)],
  ])("encodes %s", (_, text, expected) => {
    expect(encodeUtf8(text)).toEqual(expected);
  });
});

describe("decodeUtf8", () => {
  test.each([
    ["nothing", bytes(), ""],
    ["Chinese", bytes(0xe4, 0xb8, 0xad, 0x61), "中a"],
    ["a byte order mark, kept as U+FEFF", bytes(0xef, 0xbb, 0xbf, 0x23), "﻿#"],
    ["characters outside the BMP", bytes(0xf0, 0x9f, 0x91, 0xa9), "👩"],
  ])("decodes %s", (_, input, expected) => {
    expect(decodeUtf8(input)).toEqual(ok(expected));
  });

  test.each([
    ["a Latin-1 byte", bytes(0x63, 0x61, 0x66, 0xe9)],
    ["a lone continuation byte", bytes(0x80)],
    ["a sequence cut short", bytes(0xe4, 0xb8)],
    ["an overlong encoding", bytes(0xc0, 0xaf)],
    ["an overlong three-byte encoding", bytes(0xe0, 0x80, 0xaf)],
    ["an encoded surrogate", bytes(0xed, 0xa0, 0x80)],
    ["a code point past U+10FFFF", bytes(0xf4, 0x90, 0x80, 0x80)],
    ["a byte UTF-8 never uses", bytes(0xff)],
  ])("fails with InvalidUtf8 for %s", (_, input) => {
    const decoded = decodeUtf8(input);
    expect(decoded._tag === "Err" ? decoded.error._tag : decoded).toBe("InvalidUtf8");
  });

  test("decodes whatever was encoded back to the same text", () => {
    fc.assert(
      fc.property(fc.string({ unit: "grapheme" }), (text) => {
        expect(decodeUtf8(encodeUtf8(text))).toEqual(ok(text));
      }),
    );
  });
});
