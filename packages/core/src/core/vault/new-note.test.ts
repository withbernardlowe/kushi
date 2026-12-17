import { describe, expect, test } from "vitest";
import { childPath, newNotePath, type NotePath, type VaultEntry } from "./index.ts";

const path = (raw: string): NotePath => childPath(undefined, raw);
const file = (raw: string): VaultEntry => ({
  kind: "file",
  name: raw.split("/").at(-1) ?? raw,
  path: path(raw),
});
const folder = (raw: string, children: readonly VaultEntry[]): VaultEntry => ({
  kind: "folder",
  name: raw.split("/").at(-1) ?? raw,
  path: path(raw),
  children,
});

const vault: readonly VaultEntry[] = [
  folder("日記", [file("日記/2026-12-10.md")]),
  folder("工作", [folder("工作/會議", [file("工作/會議/產品會議.md")]), file("工作/規劃.md")]),
  file("想法.md"),
  file("README"),
];

const created = (typed: string, current: string | undefined) =>
  newNotePath(typed, current === undefined ? undefined : path(current), vault);

describe("where a note created from the quick switcher goes", () => {
  test("a name alone goes in the folder of the note open now, `.md` added", () => {
    expect(created("散步", "日記/2026-12-10.md")).toEqual({ _tag: "Ok", value: "日記/散步.md" });
    expect(created("週會", "工作/會議/產品會議.md")).toEqual({
      _tag: "Ok",
      value: "工作/會議/週會.md",
    });
  });

  test("a name alone goes at the top with no note open, or with one open at the top", () => {
    expect(created("散步", undefined)).toEqual({ _tag: "Ok", value: "散步.md" });
    expect(created("散步", "想法.md")).toEqual({ _tag: "Ok", value: "散步.md" });
  });

  test("a name ending in `.md` gets no second one", () => {
    expect(created("散步.md", undefined)).toEqual({ _tag: "Ok", value: "散步.md" });
  });

  test("spaces around what is typed are left out", () => {
    expect(created("  散步 ", undefined)).toEqual({ _tag: "Ok", value: "散步.md" });
  });

  test("a path with `/` counts from the top, whatever note is open", () => {
    expect(created("日記/今天", "工作/規劃.md")).toEqual({ _tag: "Ok", value: "日記/今天.md" });
    expect(created("旅行/京都/第一天", "工作/規劃.md")).toEqual({
      _tag: "Ok",
      value: "旅行/京都/第一天.md",
    });
  });

  test("a folder typed in another case is the folder already there", () => {
    const tree = [folder("Daily", [])];
    expect(newNotePath("daily/today", undefined, tree)).toEqual({
      _tag: "Ok",
      value: "Daily/today.md",
    });
  });

  test("a folder typed in full-width letters is the folder already there", () => {
    const tree = [folder("abc", [])];
    expect(newNotePath("ＡＢＣ/x", undefined, tree)).toEqual({ _tag: "Ok", value: "abc/x.md" });
  });

  test("names the rename box refuses are refused, the folders' names too", () => {
    expect(created("", undefined)).toMatchObject({ _tag: "Err", error: { _tag: "BlankName" } });
    expect(created("   ", undefined)).toMatchObject({ _tag: "Err", error: { _tag: "BlankName" } });
    expect(created("日記/", undefined)).toMatchObject({
      _tag: "Err",
      error: { _tag: "BlankName" },
    });
    expect(created("日記//今天", undefined)).toMatchObject({
      _tag: "Err",
      error: { _tag: "BlankName" },
    });
    expect(created(".隱藏", undefined)).toMatchObject({ _tag: "Err", error: { _tag: "DotName" } });
    expect(created(".git/今天", undefined)).toMatchObject({
      _tag: "Err",
      error: { _tag: "DotName" },
    });
    expect(created("a\\b", undefined)).toMatchObject({
      _tag: "Err",
      error: { _tag: "NameWithSlash" },
    });
  });

  test("a note already there, in any case, is taken", () => {
    expect(created("想法", undefined)).toEqual({
      _tag: "Err",
      error: { _tag: "NameTaken", taken: "想法.md" },
    });
    expect(created("日記/2026-12-10", "想法.md")).toMatchObject({
      _tag: "Err",
      error: { _tag: "NameTaken", taken: "2026-12-10.md" },
    });
    expect(newNotePath("today", undefined, [file("Today.md")])).toMatchObject({
      _tag: "Err",
      error: { _tag: "NameTaken", taken: "Today.md" },
    });
  });

  test("a note differing only in the width of its letters is taken", () => {
    expect(newNotePath("ｔｏｄａｙ", undefined, [file("Today.md")])).toMatchObject({
      _tag: "Err",
      error: { _tag: "NameTaken", taken: "Today.md" },
    });
  });

  test("a file standing where a folder would go takes the folder's name", () => {
    expect(created("README/今天", undefined)).toMatchObject({
      _tag: "Err",
      error: { _tag: "NameTaken", taken: "README" },
    });
  });
});
