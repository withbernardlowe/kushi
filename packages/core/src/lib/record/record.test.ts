import { describe, expect, test } from "vitest";
import { isRecord } from "./record.ts";

describe("isRecord", () => {
  test("is true for objects only, not null nor arrays nor other values", () => {
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord({})).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord("text")).toBe(false);
    expect(isRecord(1)).toBe(false);
  });
});
