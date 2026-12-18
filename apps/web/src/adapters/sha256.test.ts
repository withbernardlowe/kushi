import { expect, test } from "vitest";
import { sha256Hex } from "./sha256.ts";

test("gives the SHA-256 of the bytes in lowercase hex", async () => {
  // The SHA-256 of "abc" (FIPS 180-2, appendix B.1).
  expect(await sha256Hex(new TextEncoder().encode("abc"))).toBe(
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
});
