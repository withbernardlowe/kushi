import { expect, test } from "vitest";
import { encodeUtf8 } from "../utf8/index.ts";
import { hmacSha256Hex } from "./index.ts";

const repeated = (byte: number, times: number) => new Uint8Array(times).fill(byte);

// The test cases of RFC 4231, with their numbers there.
test.each([
  {
    number: 1,
    key: repeated(0x0b, 20),
    message: encodeUtf8("Hi There"),
    mac: "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
  },
  {
    number: 2,
    key: encodeUtf8("Jefe"),
    message: encodeUtf8("what do ya want for nothing?"),
    mac: "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
  },
  {
    number: 6,
    key: repeated(0xaa, 131),
    message: encodeUtf8("Test Using Larger Than Block-Size Key - Hash Key First"),
    mac: "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54",
  },
])("HMAC-SHA-256 of RFC 4231's test case $number", ({ key, message, mac }) => {
  expect(hmacSha256Hex(key, message)).toBe(mac);
});
