import { expect, test } from "vitest";
import { mergeByKey } from "./shared-state.ts";

type Item = { readonly key: string; readonly text: string };

const merge = (stored: readonly Item[], base: readonly Item[], mine: readonly Item[]) =>
  mergeByKey(stored, base, mine, (item) => item.key);

const item = (key: string, text = key): Item => ({ key, text });

test("what this tab added, changed and took off is put on what another tab did", () => {
  const [a, b, c] = [item("a"), item("b"), item("c")];
  const changed = item("b", "changed here");
  // Here: a taken off, b changed, d added. Elsewhere: c taken off, e added.
  expect(merge([a, b, item("e")], [a, b, c], [changed, c, item("d")])).toEqual([
    changed,
    item("e"),
    item("d"),
  ]);
});

test("one side alone changing gives that side", () => {
  const base = [item("a"), item("b")];
  const other = [item("b", "changed"), item("c")];
  expect(merge(other, base, base)).toEqual(other);
  expect(merge(base, base, other)).toEqual(other);
});
