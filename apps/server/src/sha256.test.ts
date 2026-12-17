import { describe, expect, test } from "vitest";
import { sha256Hex as sha256HexInCore } from "@kushi/core/lib/sha256/index.ts";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { sha256Hex } from "./sha256.ts";

describe("sha256Hex", () => {
  test("gives the same hex as @kushi/core's, for text and bytes", async () => {
    expect(await sha256Hex("")).toBe(sha256HexInCore(encodeUtf8("")));
    expect(await sha256Hex("筆記 abc")).toBe(sha256HexInCore(encodeUtf8("筆記 abc")));
    expect(await sha256Hex(encodeUtf8("筆記 abc"))).toBe(sha256HexInCore(encodeUtf8("筆記 abc")));
  });
});
