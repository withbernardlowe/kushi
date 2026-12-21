import { describe, expect, test } from "vitest";
import { childPath, type VaultEntry } from "../vault/index.ts";
import { createLinkSearch, linkTextOf, markedPieces, vaultFilesOf } from "./index.ts";

/** A tree holding a file at each of `paths`, with the folders above them. */
const treeOf = (paths: readonly string[], parent?: string): VaultEntry[] => {
  const prefix = parent === undefined ? "" : `${parent}/`;
  const files = paths.filter((path) => !path.includes("/"));
  const folders = [
    ...new Set(paths.filter((path) => path.includes("/")).map((path) => path.split("/")[0] ?? "")),
  ];
  return [
    ...files.map((name): VaultEntry => ({
      kind: "file",
      name,
      path: childPath(undefined, prefix + name),
    })),
    ...folders.map((name): VaultEntry => ({
      kind: "folder",
      name,
      path: childPath(undefined, prefix + name),
      children: treeOf(
        paths
          .filter((path) => path.startsWith(`${name}/`))
          .map((path) => path.slice(name.length + 1)),
        prefix + name,
      ),
    })),
  ];
};

const search = (paths: readonly string[], query: string): string[] =>
  createLinkSearch(vaultFilesOf(treeOf(paths)))
    .search(query)
    .map((suggestion) => suggestion.target.path);

describe("link suggestions", () => {
  test("a Chinese name is found by any piece of it", () => {
    expect(search(["中文輸入法的精妙奧義.md", "散步.md"], "精妙")).toEqual([
      "中文輸入法的精妙奧義.md",
    ]);
  });

  test("English names match whatever the case", () => {
    expect(search(["Kushi 設計.md", "其他.md"], "kushi")).toEqual(["Kushi 設計.md"]);
    expect(search(["kushi.md"], "KUSHI")).toEqual(["kushi.md"]);
  });

  test("full-width and half-width letters and digits are the same", () => {
    expect(search(["ＡＢＣ筆記.md", "其他.md"], "ABC")).toEqual(["ＡＢＣ筆記.md"]);
    expect(search(["abc 2026.md"], "ａｂｃ ２０２６")).toEqual(["abc 2026.md"]);
  });

  test("terms split by spaces must all appear, anywhere in the name", () => {
    expect(
      search(["會議 2026-01.md", "2026 年度會議.md", "會議 2025.md", "2026 計畫.md"], "會議 2026"),
    ).toEqual(["2026 年度會議.md", "會議 2026-01.md"]);
  });

  test("a file whose name does not match is found by its folders, after the names that match", () => {
    expect(search(["日記/2026-12-10.md", "日記/散步.md", "舊日記.md", "想法.md"], "日記")).toEqual([
      "舊日記.md",
      "日記/散步.md",
      "日記/2026-12-10.md",
    ]);
  });

  test("terms can match partly the name and partly the folders", () => {
    expect(search(["日記/散步.md", "日記/想法.md", "散步.md"], "日記 散步")).toEqual([
      "日記/散步.md",
    ]);
  });

  test("names that start with a term come first, then names holding it, then folders", () => {
    expect(
      search(
        ["設計/總覽.md", "介面設計的原則.md", "設計.md", "新設計.md", "設計稿/設計師筆記.md"],
        "設計",
      ),
    ).toEqual([
      "設計.md",
      "設計稿/設計師筆記.md",
      "新設計.md",
      "介面設計的原則.md",
      "設計/總覽.md",
    ]);
  });

  test("within a tier, shorter names come first, then natural order", () => {
    expect(
      search(["a/筆記10.md", "筆記2.md", "筆記.md", "b/筆記10.md", "筆記1.md"], "筆記"),
    ).toEqual(["筆記.md", "筆記1.md", "筆記2.md", "a/筆記10.md", "b/筆記10.md"]);
    expect(search(["長長的筆記.md", "x筆記.md", "我的筆記.md"], "筆記")).toEqual([
      "x筆記.md",
      "我的筆記.md",
      "長長的筆記.md",
    ]);
  });

  test("files in folders are found by their name", () => {
    expect(search(["日記/2026-12-10.md", "想法.md"], "12-10")).toEqual(["日記/2026-12-10.md"]);
  });

  test("an empty query lists the first ten names in natural order", () => {
    const paths = Array.from({ length: 12 }, (_, index) => `${12 - index}.md`);
    expect(search(paths, "")).toEqual([
      "1.md",
      "2.md",
      "3.md",
      "4.md",
      "5.md",
      "6.md",
      "7.md",
      "8.md",
      "9.md",
      "10.md",
    ]);
  });

  test("never more than ten suggestions", () => {
    const paths = Array.from({ length: 30 }, (_, index) => `筆記${index}.md`);
    expect(search(paths, "筆記")).toHaveLength(10);
  });

  test("nothing matches: no suggestions", () => {
    expect(search(["散步.md"], "飛行")).toEqual([]);
  });

  test("a note's name is matched without .md; other files keep their extension", () => {
    expect(search(["想法.md"], "md")).toEqual([]);
    expect(search(["aaa.jpeg"], "jpeg")).toEqual(["aaa.jpeg"]);
  });

  test("each suggestion is shown by its name: a note without .md, other files whole", () => {
    const shown = createLinkSearch(vaultFilesOf(treeOf(["想法.md", "aaa.jpeg"])))
      .search("")
      .map((suggestion) => suggestion.name.text);
    expect(shown.toSorted()).toEqual(["aaa.jpeg", "想法"].toSorted());
  });

  test("punctuation is not matched: a date found by its digits alone", () => {
    expect(search(["2026-12-12.md", "2026-12-21.md"], "20261212")).toEqual(["2026-12-12.md"]);
    expect(search(["2026-12-12.md", "2026-11-11.md"], "1212")).toEqual(["2026-12-12.md"]);
  });

  test("Chinese and full-width punctuation is not matched either", () => {
    expect(search(["讀書會・筆記.md", "讀書會.md"], "會筆")).toEqual(["讀書會・筆記.md"]);
    expect(search(["會議（草稿）、定稿.md"], "草稿定稿")).toEqual(["會議（草稿）、定稿.md"]);
    expect(search(["2026－12－12.md"], "2026-12-12")).toEqual(["2026－12－12.md"]);
  });

  test("a slash typed is not matched: a date typed with slashes, and a folder with its name", () => {
    expect(search(["日記/2026-12-12.md", "2026-12-21.md"], "2026/12/12")).toEqual([
      "日記/2026-12-12.md",
    ]);
    expect(search(["日記/2026-12-12.md", "2026-12-12.md"], "日記/2026")).toEqual([
      "日記/2026-12-12.md",
    ]);
  });

  test("spaces in a name are not matched, while spaces typed still split terms", () => {
    expect(search(["my note.md", "my other note.md"], "mynote")).toEqual(["my note.md"]);
    expect(search(["讀書會筆記.md", "讀書.md"], "讀 筆")).toEqual(["讀書會筆記.md"]);
  });

  test("letters are still matched in order, not skipped over", () => {
    expect(search(["讀書會筆記.md"], "讀筆")).toEqual([]);
  });

  test("a name starting with the digits typed comes first", () => {
    expect(search(["備忘 2026-12-12.md", "2026-12-12 會議.md"], "20261212")).toEqual([
      "2026-12-12 會議.md",
      "備忘 2026-12-12.md",
    ]);
  });

  test("dot files and what is in dot folders never show", () => {
    expect(search([".obsidian/app.json", ".DS_Store", "a/.hidden.md", "a/b.md"], "")).toEqual([
      "a/b.md",
    ]);
  });
});

describe("a search of notes only (the quick switcher)", () => {
  const searchNotes = (paths: readonly string[], query: string): string[] =>
    createLinkSearch(vaultFilesOf(treeOf(paths)), { notesOnly: true })
      .search(query)
      .map((suggestion) => suggestion.target.path);

  test("lists no file other than a note, typed or not", () => {
    const paths = ["散步.md", "散步.png", "附件/散步.jpeg", "日記/散步.md"];
    // The same name: by path, in natural order.
    expect(searchNotes(paths, "")).toEqual(["日記/散步.md", "散步.md"]);
    expect(searchNotes(paths, "散步")).toEqual(["日記/散步.md", "散步.md"]);
    expect(searchNotes(paths, "附件")).toEqual([]);
  });

  test("matches and ranks the way the link suggestions do", () => {
    const paths = ["設計/總覽.md", "介面設計的原則.md", "設計.md", "設計.png", "新設計.md"];
    expect(searchNotes(paths, "設計")).toEqual([
      "設計.md",
      "新設計.md",
      "介面設計的原則.md",
      "設計/總覽.md",
    ]);
  });

  test("ten notes at most, however many other files come before them", () => {
    const paths = [
      ...Array.from({ length: 20 }, (_, index) => `a${index}.png`),
      ...Array.from({ length: 12 }, (_, index) => `b${index}.md`),
    ];
    expect(searchNotes(paths, "")).toHaveLength(10);
    expect(searchNotes(paths, "")[0]).toBe("b0.md");
    expect(searchNotes(paths, "b")).toHaveLength(10);
  });

  test("a longer query narrows what the shorter one found, still notes only", () => {
    const notes = createLinkSearch(
      vaultFilesOf(treeOf(["會議.png", "會議記錄.md", "會議記錄.png"])),
      { notesOnly: true },
    );
    const paths = (query: string) => notes.search(query).map((found) => found.target.path);
    expect(paths("會")).toEqual(["會議記錄.md"]);
    expect(paths("會議記")).toEqual(["會議記錄.md"]);
  });
});

/** `text` with each of `ranges` in brackets, to read which characters matched. */
const marked = (text: string, ranges: readonly { from: number; to: number }[]): string =>
  ranges.reduceRight(
    (shown, { from, to }) => `${shown.slice(0, from)}[${shown.slice(from, to)}]${shown.slice(to)}`,
    text,
  );

/** Each suggestion's name and folder, the characters that matched in brackets. */
const matched = (paths: readonly string[], query: string): string[] =>
  createLinkSearch(vaultFilesOf(treeOf(paths)))
    .search(query)
    .map(({ target, name, nameMatches, folderMatches }) => {
      const folder = target.path.includes("/")
        ? target.path.slice(0, target.path.lastIndexOf("/"))
        : "";
      return `${marked(name.text, nameMatches)} | ${marked(folder, folderMatches)}`;
    });

describe("what matched in each suggestion", () => {
  test("the characters of the name that match a term", () => {
    expect(matched(["中文輸入法的精妙奧義.md"], "精妙")).toEqual(["中文輸入法的[精妙]奧義 | "]);
  });

  test("each term, where it is first in the name", () => {
    expect(matched(["會議 會議 2026.md"], "2026 會議")).toEqual(["[會議] 會議 [2026] | "]);
  });

  test("terms in the folder are marked in the folder, each in each field it is in", () => {
    expect(matched(["工作/會議/產品會議.md"], "會議 產品")).toEqual(["[產品][會議] | 工作/[會議]"]);
  });

  test("terms that overlap are one range", () => {
    expect(matched(["abcd.md"], "abc bcd")).toEqual(["[abcd] | "]);
  });

  test("full-width, half-width and case: the original characters are marked", () => {
    expect(matched(["ＡＢＣ筆記.md"], "abc")).toEqual(["[ＡＢＣ]筆記 | "]);
    expect(matched(["Kushi 設計.md"], "KUSHI")).toEqual(["[Kushi] 設計 | "]);
    expect(matched(["㍿.md"], "株式")).toEqual(["[㍿] | "]);
  });

  test("a letter written with a combining mark is marked whole", () => {
    expect(matched(["cafe\u0301 noir.md"], "café")).toEqual(["[cafe\u0301] noir | "]);
  });

  test("a file other than a note is marked in its whole name", () => {
    expect(matched(["photo.jpeg"], "o.jp")).toEqual(["phot[o.jp]eg | "]);
  });

  test("punctuation and spaces between what matched are marked with it, not those around it", () => {
    expect(matched(["2026-12-12.md"], "20261212")).toEqual(["[2026-12-12] | "]);
    expect(matched(["(2026-12-12).md"], "1212")).toEqual(["(2026-[12-12]) | "]);
    expect(matched(["my note.md"], "mynote")).toEqual(["[my note] | "]);
    expect(matched(["日記/2026-12-12.md"], "2026/12/12")).toEqual(["[2026-12-12] | 日記"]);
  });

  test("nothing typed: nothing marked", () => {
    expect(matched(["日記/散步.md"], "")).toEqual(["散步 | 日記"]);
  });
});

describe("link text", () => {
  test("a note is written without .md", () => {
    const files = vaultFilesOf(treeOf(["日記/想法.md"]));
    expect(linkTextOf(files, childPath(undefined, "日記/想法.md"))).toBe("想法");
  });

  test("other files keep their extension", () => {
    const files = vaultFilesOf(treeOf(["附件/aaa.jpeg"]));
    expect(linkTextOf(files, childPath(undefined, "附件/aaa.jpeg"))).toBe("aaa.jpeg");
  });
});

describe("the pieces a list shows bold", () => {
  test("a text cut where what matched starts and ends", () => {
    expect(
      markedPieces("中文輸入法", [
        { from: 0, to: 2 },
        { from: 3, to: 4 },
      ]),
    ).toEqual([
      { text: "中文", matched: true },
      { text: "輸", matched: false },
      { text: "入", matched: true },
      { text: "法", matched: false },
    ]);
  });

  test("a part of the text: ranges cut at its edges", () => {
    expect(markedPieces("photo.jpeg", [{ from: 4, to: 8 }], 5)).toEqual([
      { text: ".jp", matched: true },
      { text: "eg", matched: false },
    ]);
    expect(markedPieces("photo.jpeg", [{ from: 4, to: 8 }], 0, 5)).toEqual([
      { text: "phot", matched: false },
      { text: "o", matched: true },
    ]);
  });

  test("nothing matched: the text whole, or nothing when it is empty", () => {
    expect(markedPieces("散步", [])).toEqual([{ text: "散步", matched: false }]);
    expect(markedPieces("", [])).toEqual([]);
  });
});
