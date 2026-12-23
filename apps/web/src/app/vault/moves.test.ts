import { describe, expect, test } from "vitest";
import { parseNotePath } from "@kushi/core/core/vault/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { createMoves } from "./moves.ts";

const at = (raw: string) => {
  const path = parseNotePath(raw);
  return path._tag === "Ok" ? path.value : panic(`"${raw}" is not a path`);
};

describe("where what was at a path may be now", () => {
  test("is nowhere else when nothing there was moved", () => {
    const moves = createMoves();
    moves.add([[at("專案"), at("計畫")]]);
    expect(moves.placesOf(at("專案二/總覽.md"))).toEqual([]);
  });

  test("follows it through every move, of itself and of folders above it", () => {
    const moves = createMoves();
    moves.add([[at("a/x.md"), at("a/y.md")]]);
    moves.add([[at("a"), at("b")]]);
    moves.add([[at("b"), at("c/b")]]);
    // First what may have been put at a/x.md once the first was renamed: the vault says whether it was.
    expect(moves.placesOf(at("a/x.md"))).toEqual(["c/b/x.md", "c/b/y.md"]);
  });

  test("is first where the last thing there went, when the path was taken again", () => {
    const moves = createMoves();
    moves.add([[at("a.md"), at("舊.md")]]);
    moves.add([[at("a.md"), at("新.md")]]);
    expect(moves.placesOf(at("a.md"))).toEqual(["新.md", "舊.md"]);
  });
});
