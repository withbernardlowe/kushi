import { describe, expect, test } from "vitest";
import { childPath, type NotePath } from "../vault/index.ts";
import { folderContents, type NoteListFile } from "./index.ts";

const path = (raw: string): NotePath => childPath(undefined, raw);
const file = (raw: string, modifiedAt?: number): NoteListFile => ({ path: path(raw), modifiedAt });

/** What is in `folder`, by path, of a vault of these files and folders. */
const contentsOf = (
  folder: string,
  { files = [], folders }: { files?: readonly NoteListFile[]; folders: readonly string[] },
) => {
  const contents = folderContents({ files, folders: folders.map(path), folder: path(folder) });
  return (
    contents && {
      subfolders: contents.subfolders.map((subfolder) => subfolder.folder),
      notes: contents.notes,
      otherFiles: contents.otherFiles,
    }
  );
};

describe("what is in a folder", () => {
  test("is what is right in it, nothing further down and nothing beside it", () => {
    expect(
      contentsOf("專案", {
        folders: ["專案", "專案/Kushi", "專案/Kushi/圖", "專案二", "日記"],
        files: [
          file("專案/總覽.md", 1),
          file("專案/地圖.png", 1),
          file("專案/Kushi/設計.md", 1),
          file("專案二/別的.md", 1),
          file("收件匣.md", 1),
        ],
      }),
    ).toEqual({
      subfolders: ["專案/Kushi"],
      notes: ["專案/總覽.md"],
      otherFiles: ["專案/地圖.png"],
    });
  });

  test("has its folders in natural order", () => {
    expect(
      contentsOf("書", { folders: ["書/第 10 章", "書", "書/第 2 章", "書/第 1 章"] })?.subfolders,
    ).toEqual(["書/第 1 章", "書/第 2 章", "書/第 10 章"]);
  });

  test("has its notes last modified first, those with no time known last, in natural order", () => {
    expect(
      contentsOf("書", {
        folders: ["書"],
        files: [
          file("書/第 10 次.md"),
          file("書/舊.md", 100),
          file("書/第 2 次.md"),
          file("書/新.md", 300),
        ],
      })?.notes,
    ).toEqual(["書/新.md", "書/舊.md", "書/第 2 次.md", "書/第 10 次.md"]);
  });

  test("has its other files in natural order, whenever they were modified", () => {
    expect(
      contentsOf("圖", {
        folders: ["圖"],
        files: [file("圖/圖 10.png", 300), file("圖/圖 2.png", 100), file("圖/圖 1.pdf", 200)],
      })?.otherFiles,
    ).toEqual(["圖/圖 1.pdf", "圖/圖 2.png", "圖/圖 10.png"]);
  });

  test("leaves out dot files and dot folders", () => {
    expect(
      contentsOf("專案", {
        folders: ["專案", "專案/.git", "專案/a"],
        files: [file("專案/.隱藏.md", 1), file("專案/.DS_Store", 1), file("專案/a.md", 1)],
      }),
    ).toEqual({ subfolders: ["專案/a"], notes: ["專案/a.md"], otherFiles: [] });
  });

  test("is nothing for an empty folder, and undefined for one that is not there", () => {
    expect(contentsOf("空", { folders: ["空"] })).toEqual({
      subfolders: [],
      notes: [],
      otherFiles: [],
    });
    expect(contentsOf("沒有", { folders: ["空"] })).toBeUndefined();
  });

  describe("with a limit", () => {
    const notes = [file("書/舊.md", 100), file("書/新.md", 300), file("書/中.md", 200)];
    const others = [file("書/圖 2.png"), file("書/圖 1.png")];
    const limited = (files: readonly NoteListFile[], limit?: number) =>
      folderContents({
        files,
        folders: ["書", "書/a", "書/b"].map(path),
        folder: path("書"),
        limit,
      });

    test("has everything when there are as many files as the limit", () => {
      expect(limited([...others, ...notes], 5)).toMatchObject({
        notes: ["書/新.md", "書/中.md", "書/舊.md"],
        otherFiles: ["書/圖 1.png", "書/圖 2.png"],
        leftOut: { notes: 0, otherFiles: 0 },
      });
    });

    test("has the notes last modified, counting those left out", () => {
      expect(limited(notes, 2)).toMatchObject({
        notes: ["書/新.md", "書/中.md"],
        leftOut: { notes: 1, otherFiles: 0 },
      });
    });

    test("has other files only in the places the notes leave", () => {
      expect(limited([...others, ...notes], 4)).toMatchObject({
        notes: ["書/新.md", "書/中.md", "書/舊.md"],
        otherFiles: ["書/圖 1.png"],
        leftOut: { notes: 0, otherFiles: 1 },
      });
      expect(limited([...others, ...notes], 2)).toMatchObject({
        notes: ["書/新.md", "書/中.md"],
        otherFiles: [],
        leftOut: { notes: 1, otherFiles: 2 },
      });
    });

    test("does not count the folders, and has them all", () => {
      expect(limited(notes, 1)?.subfolders.map((subfolder) => subfolder.name)).toEqual(["a", "b"]);
    });

    test("left out, has every file", () => {
      expect(limited([...others, ...notes])).toMatchObject({
        notes: ["書/新.md", "書/中.md", "書/舊.md"],
        otherFiles: ["書/圖 1.png", "書/圖 2.png"],
        leftOut: { notes: 0, otherFiles: 0 },
      });
    });
  });
});
