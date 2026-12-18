// The format of a Local Copy's hash cache, shared by the CLI and the app.
// The text below is what both write; a change that breaks it makes each
// read every file again after the other has listed the folder.
import { expect, test } from "vitest";
import { cachedHash, cacheTime, hashCacheText, parseHashCache } from "./hash-cache.ts";

const CACHE_TEXT = `{"files":{"a.md":{"hash":"aaa","size":3,"modified":1765400000123},"img/b.png":{"hash":"bbb","size":40000000,"modified":1765400000456}}}
`;

test("a cache reads from and writes to the shared text", () => {
  const cache = parseHashCache(CACHE_TEXT);
  expect(cachedHash(cache, "img/b.png", 40_000_000, 1_765_400_000_456)).toBe("bbb");
  expect(hashCacheText(cache)).toBe(CACHE_TEXT);
});

test("an entry is used only while the file's size and time are both unchanged", () => {
  const cache = parseHashCache(CACHE_TEXT);
  expect(cachedHash(cache, "a.md", 3, 1_765_400_000_123)).toBe("aaa");
  expect(cachedHash(cache, "a.md", 4, 1_765_400_000_123)).toBeUndefined();
  expect(cachedHash(cache, "a.md", 3, 1_765_400_000_124)).toBeUndefined();
  expect(cachedHash(cache, "c.md", 3, 1_765_400_000_123)).toBeUndefined();
});

test("Node's fractional milliseconds agree with the browser's whole ones", () => {
  expect(cacheTime(1_765_400_000_123.987)).toBe(cacheTime(1_765_400_000_123));
});

test("a text that is not a cache, or an entry that is not one, is left out", () => {
  expect(parseHashCache(undefined).size).toBe(0);
  expect(parseHashCache("{ torn").size).toBe(0);
  const cache = parseHashCache(
    '{"files":{"a.md":{"hash":"aaa","size":-1,"modified":1},"b.md":{"hash":"bbb","size":1,"modified":2}}}',
  );
  expect([...cache.keys()]).toEqual(["b.md"]);
});
