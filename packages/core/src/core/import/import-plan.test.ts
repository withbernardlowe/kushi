import { describe, expect, test } from "vitest";
import { notePath } from "../vault/vault-contract.ts";
import { type ImportInput, planImport, type SourceEntry } from "./import-plan.ts";

/** 17 December, 15:02, in local time. */
const at = new Date(2026, 11, 17, 15, 2);

const file = (name: string, size = 1): SourceEntry => ({ kind: "file", name, size });
const folder = (name: string, ...children: SourceEntry[]): SourceEntry => ({
  kind: "folder",
  name,
  children,
});

const nothingExcluded = { isExcluded: () => false };

const input = (overrides: Partial<ImportInput>): ImportInput => ({
  source: [],
  target: undefined,
  excluded: nothingExcluded,
  existing: new Map(),
  identical: new Set(),
  at,
  ...overrides,
});

describe("an import plan", () => {
  test("keeps the dropped folders as they are, empty ones too", () => {
    const plan = planImport(
      input({
        source: [folder("aaa", folder("bbb"), file("ccc.md", 12)), file("圖.png", 30)],
        target: notePath("專案"),
        existing: new Map([["專案", "folder"]]),
      }),
    );
    expect(plan.folders).toEqual(["專案/aaa", "專案/aaa/bbb"]);
    expect(plan.files).toEqual([
      { from: "aaa/ccc.md", to: "專案/aaa/ccc.md", size: 12 },
      { from: "圖.png", to: "專案/圖.png", size: 30 },
    ]);
    expect(plan.renamed).toEqual([]);
    expect(plan.skipped).toEqual([]);
    expect(plan.excluded).toEqual([]);
  });

  test("puts what is dropped on the root at the top of the vault", () => {
    const plan = planImport(input({ source: [folder("aaa", file("a.md"))] }));
    expect(plan.folders).toEqual(["aaa"]);
    expect(plan.files.map((planned) => planned.to)).toEqual(["aaa/a.md"]);
  });

  test("goes into a folder the vault already has instead of making it again", () => {
    const plan = planImport(
      input({
        source: [folder("Notes", file("new.md"))],
        existing: new Map([
          ["notes", "folder"],
          ["notes/old.md", "file"],
        ]),
      }),
    );
    expect(plan.folders).toEqual([]);
    expect(plan.files.map((planned) => planned.to)).toEqual(["notes/new.md"]);
  });

  test("leaves out what the rules exclude, without going into an excluded folder", () => {
    const rules = {
      isExcluded: (path: string, kind: "file" | "folder") =>
        (kind === "folder" && path.split("/").includes(".obsidian")) || path.endsWith(".DS_Store"),
    };
    const plan = planImport(
      input({
        source: [
          folder(
            "Obsidian 筆記",
            folder(".obsidian", file("workspace.json")),
            file(".DS_Store"),
            file("a.md"),
          ),
        ],
        target: notePath("專案"),
        excluded: rules,
      }),
    );
    expect(plan.excluded).toEqual([
      { from: "Obsidian 筆記/.obsidian", kind: "folder" },
      { from: "Obsidian 筆記/.DS_Store", kind: "file" },
    ]);
    expect(plan.files.map((planned) => planned.to)).toEqual(["專案/Obsidian 筆記/a.md"]);
    expect(plan.folders).toEqual(["專案/Obsidian 筆記"]);
  });

  test("asks the rules about the path the entry would have in the vault", () => {
    const asked: string[] = [];
    planImport(
      input({
        source: [folder("a", file("b.md"))],
        target: notePath("專案"),
        excluded: {
          isExcluded: (path) => {
            asked.push(path);
            return false;
          },
        },
      }),
    );
    expect(asked).toEqual(["專案/a", "專案/a/b.md"]);
  });

  test("skips a file whose path the vault already has with the same content", () => {
    const plan = planImport(
      input({
        source: [folder("aaa", file("ccc.md"))],
        existing: new Map([
          ["aaa", "folder"],
          ["aaa/ccc.md", "file"],
        ]),
        identical: new Set(["aaa/ccc.md"]),
      }),
    );
    expect(plan.files).toEqual([]);
    expect(plan.skipped).toEqual([{ from: "aaa/ccc.md", to: "aaa/ccc.md" }]);
  });

  test("saves a file with different content under a new name, never over the one there", () => {
    const plan = planImport(
      input({
        source: [file("散步.md", 5), file("圖.png", 7)],
        existing: new Map([
          ["散步.md", "file"],
          ["圖.png", "file"],
        ]),
      }),
    );
    expect(plan.files).toEqual([
      { from: "散步.md", to: "散步（匯入 12-17 15.02）.md", size: 5 },
      { from: "圖.png", to: "圖（匯入 12-17 15.02）.png", size: 7 },
    ]);
    expect(plan.renamed).toEqual([
      { from: "散步.md", to: "散步（匯入 12-17 15.02）.md" },
      { from: "圖.png", to: "圖（匯入 12-17 15.02）.png" },
    ]);
  });

  test("adds a number to the new name when that is taken too, counting up from 2", () => {
    const plan = planImport(
      input({
        source: [file("散步.md")],
        existing: new Map([
          ["散步.md", "file"],
          ["散步（匯入 12-17 15.02）.md", "file"],
          ["散步（匯入 12-17 15.02 2）.md", "file"],
        ]),
      }),
    );
    expect(plan.files.map((planned) => planned.to)).toEqual(["散步（匯入 12-17 15.02 3）.md"]);
  });

  test("takes names differing only in case as the same, as macOS and Windows do", () => {
    const plan = planImport(
      input({ source: [file("README.md")], existing: new Map([["readme.md", "file"]]) }),
    );
    expect(plan.files.map((planned) => planned.to)).toEqual(["README（匯入 12-17 15.02）.md"]);
  });

  test("renames a folder where the vault has a file of that name, with what is in it", () => {
    const plan = planImport(
      input({
        source: [folder("aaa", file("b.md"))],
        existing: new Map([["aaa", "file"]]),
      }),
    );
    expect(plan.folders).toEqual(["aaa（匯入 12-17 15.02）"]);
    expect(plan.files.map((planned) => planned.to)).toEqual(["aaa（匯入 12-17 15.02）/b.md"]);
    expect(plan.renamed).toEqual([{ from: "aaa", to: "aaa（匯入 12-17 15.02）" }]);
  });

  test("works into a subfolder of the target the vault already has, file by file", () => {
    const plan = planImport(
      input({
        source: [folder("aaa", file("same.md"), file("changed.md"), file("new.md"))],
        target: notePath("專案/子"),
        existing: new Map([
          ["專案", "folder"],
          ["專案/子", "folder"],
          ["專案/子/aaa", "folder"],
          ["專案/子/aaa/same.md", "file"],
          ["專案/子/aaa/changed.md", "file"],
        ]),
        identical: new Set(["aaa/same.md"]),
      }),
    );
    expect(plan.folders).toEqual([]);
    expect(plan.skipped.map((skipped) => skipped.to)).toEqual(["專案/子/aaa/same.md"]);
    expect(plan.files.map((planned) => planned.to)).toEqual([
      "專案/子/aaa/changed（匯入 12-17 15.02）.md",
      "專案/子/aaa/new.md",
    ]);
  });

  test("lists the names that cannot be in a vault, and leaves them out", () => {
    const plan = planImport(input({ source: [file("a\\b.md"), file("ok.md")] }));
    expect(plan.unnamable).toEqual(["a\\b.md"]);
    expect(plan.files.map((planned) => planned.to)).toEqual(["ok.md"]);
  });

  test("gives names in NFC, the form the vault compares them in", () => {
    const decomposed = "café.md";
    const plan = planImport(input({ source: [file(decomposed)] }));
    expect(plan.files).toEqual([{ from: decomposed, to: "café.md", size: 1 }]);
  });
});
