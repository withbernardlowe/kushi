import { array, assert, constantFrom, property, string, uint8Array } from "fast-check";
import { describe, expect, test } from "vitest";
import { type NotePath, parseNotePath } from "../../core/vault/index.ts";
import { notePath } from "../../core/vault/vault-contract.ts";
import { panic } from "../../lib/result/index.ts";
import { extensionOf, parsePathKey, type PathKey, pathToken } from "./index.ts";

const key = (raw: string): PathKey => parsePathKey(raw) ?? panic("not a key");
const ONE = key("0123456789abcdef".repeat(4));
const OTHER = key("fedcba9876543210".repeat(4));

const keys = uint8Array({ minLength: 32, maxLength: 32 }).map((bytes) =>
  key([...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")),
);
/** Paths whose names are too long to turn up in a token by chance. */
const paths = array(
  // A slash inside one would split it into shorter names.
  string({ unit: "grapheme", minLength: 6, maxLength: 30 }).filter((name) => !name.includes("/")),
  { minLength: 1, maxLength: 4 },
)
  .map((names) => parseNotePath(names.join("/")))
  .filter((parsed) => parsed._tag === "Ok")
  .map((parsed): NotePath => parsed.value);

describe("a path token (路徑代號)", () => {
  test("says a file from a folder, and is short enough to paste", () => {
    expect(pathToken(ONE, "file", notePath("旅行/京都.md"))).toMatch(/^f-[0-9a-z]{10}$/);
    expect(pathToken(ONE, "folder", notePath("旅行"))).toMatch(/^d-[0-9a-z]{10}$/);
  });

  test("never holds a name of the path, and comes out the same every time", () => {
    assert(
      property(keys, paths, constantFrom("file", "folder"), (vaultKey, path, kind) => {
        const token = pathToken(vaultKey, kind, path);
        expect(pathToken(vaultKey, kind, path)).toBe(token);
        for (const name of path.split("/")) expect(token).not.toContain(name);
      }),
    );
  });

  test("differs by path and by vault", () => {
    const token = pathToken(ONE, "file", notePath("a.md"));
    expect(pathToken(ONE, "file", notePath("b.md"))).not.toBe(token);
    expect(pathToken(OTHER, "file", notePath("a.md"))).not.toBe(token);
  });

  test("a key is 32 bytes in hex, and nothing else", () => {
    expect(parsePathKey("ab".repeat(32))).toBe("ab".repeat(32));
    expect(parsePathKey("ab".repeat(31))).toBeUndefined();
    expect(parsePathKey("旅行".repeat(32))).toBeUndefined();
    expect(parsePathKey(undefined)).toBeUndefined();
  });
});

describe("the extension that goes with a token", () => {
  test.each([
    ["旅行/京都.md", "md"],
    ["圖/照片.PNG", "png"],
    ["沒有副檔名", undefined],
    [".gitignore", undefined],
    // What follows a dot may be part of the name, so only known extensions are told.
    ["會議.給老闆的信", "other"],
    ["2026.secret", "other"],
  ])("of %s is %s", (path, extension) => {
    expect(extensionOf(notePath(path))).toBe(extension);
  });
});
