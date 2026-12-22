import { describe, expect, test } from "vitest";
import { childPath, filesIn, foldersIn, type NotePath, type VaultEntry } from "../vault/index.ts";
import { noteList, type NoteListFile } from "./index.ts";

/** Thursday 10 December 2026, 15:30 local time. */
const NOW = new Date(2026, 11, 10, 15, 30);

const file = (path: string, modified: Date | undefined): NoteListFile => ({
  path: childPath(undefined, path),
  modifiedAt: modified?.getTime(),
});

/** The note list of the whole vault, or of what is under `filterFolder`. */
const listOf = (files: readonly NoteListFile[], filterFolder?: NotePath, now = NOW) =>
  noteList({ files, folders: [], filterFolder, now });

const pathsOf = (files: readonly NoteListFile[], filterFolder?: NotePath): string[] =>
  listOf(files, filterFolder).groups.flatMap((group) => group.notes.map((note) => note.path));

describe("the notes listed", () => {
  test("come last modified first, whatever order and folder the files are in", () => {
    expect(
      pathsOf([
        file("b.md", new Date(2026, 11, 10, 9, 0)),
        file("專案/Kushi/a.md", new Date(2024, 2, 1)),
        file("日記/c.md", new Date(2026, 11, 10, 15, 0)),
        file("d.md", new Date(2026, 11, 10, 12, 0)),
      ]),
    ).toEqual(["日記/c.md", "d.md", "b.md", "專案/Kushi/a.md"]);
  });

  test("modified at the same moment come in the natural order of their paths", () => {
    const at = new Date(2026, 11, 10, 9, 0);
    expect(pathsOf([file("10.md", at), file("2.md", at), file("1.md", at)])).toEqual([
      "1.md",
      "2.md",
      "10.md",
    ]);
  });

  test("are notes only, no image or other file", () => {
    const at = new Date(2026, 11, 10, 9, 0);
    expect(pathsOf([file("a.md", at), file("a.png", at), file("b.pdf", at)])).toEqual(["a.md"]);
  });

  test("leave out dot files and what is under a dot folder at any level", () => {
    const at = new Date(2026, 11, 10, 9, 0);
    expect(
      pathsOf([
        file(".trash/a.md", at),
        file("專案/.obsidian/外掛/b.md", at),
        file("專案/.c.md", at),
        file("專案/d.e.md", at),
      ]),
    ).toEqual(["專案/d.e.md"]);
  });
});

/** Each group's title with the paths of its notes. */
const groupsOf = (files: readonly NoteListFile[], now = NOW): [string, string[]][] =>
  listOf(files, undefined, now).groups.map(({ title, notes }) => [
    title,
    notes.map(({ path }) => path),
  ]);

describe("the groups", () => {
  test("are today, yesterday, the past 7 days, this month, this year and earlier, in that order", () => {
    expect(
      groupsOf([
        file("更早.md", new Date(2024, 2, 1)),
        file("今年.md", new Date(2026, 5, 1)),
        file("本月.md", new Date(2026, 11, 1)),
        file("這週.md", new Date(2026, 11, 8)),
        file("昨天.md", new Date(2026, 11, 9)),
        file("今天.md", new Date(2026, 11, 10, 8, 0)),
      ]),
    ).toEqual([
      ["今天", ["今天.md"]],
      ["昨天", ["昨天.md"]],
      ["過去 7 天", ["這週.md"]],
      ["本月", ["本月.md"]],
      ["今年", ["今年.md"]],
      ["更早", ["更早.md"]],
    ]);
  });

  test("without notes are left out", () => {
    expect(
      groupsOf([
        file("a.md", new Date(2026, 11, 10, 8, 0)),
        file("b.md", new Date(2024, 2, 1)),
        file("圖.png", new Date(2026, 11, 8)),
      ]),
    ).toEqual([
      ["今天", ["a.md"]],
      ["更早", ["b.md"]],
    ]);
    expect(groupsOf([])).toEqual([]);
  });

  test("today starts at midnight, so a note leaves it when the day ends", () => {
    const files = [
      file("前.md", new Date(2026, 11, 9, 23, 59, 59, 999)),
      file("後.md", new Date(2026, 11, 10, 0, 0)),
    ];
    expect(groupsOf(files, new Date(2026, 11, 10, 23, 59, 59, 999))).toEqual([
      ["今天", ["後.md"]],
      ["昨天", ["前.md"]],
    ]);
    expect(groupsOf(files, new Date(2026, 11, 11, 0, 0))).toEqual([
      ["昨天", ["後.md"]],
      ["過去 7 天", ["前.md"]],
    ]);
  });

  test("yesterday on the 1st of a month or a year is the last day of the one before", () => {
    const files = [file("除夕.md", new Date(2026, 11, 31, 0, 0))];
    expect(groupsOf(files, new Date(2027, 0, 1, 9, 0))).toEqual([["昨天", ["除夕.md"]]]);
    const monthEnd = [file("月底.md", new Date(2026, 10, 30, 0, 0))];
    expect(groupsOf(monthEnd, new Date(2026, 11, 1, 9, 0))).toEqual([["昨天", ["月底.md"]]]);
  });

  test("the past 7 days are the 7 calendar days before today, whatever the time now", () => {
    const files = [
      file("第 7 天.md", new Date(2026, 11, 13, 0, 0)),
      file("第 8 天.md", new Date(2026, 11, 12, 23, 59, 59, 999)),
    ];
    for (const now of [new Date(2026, 11, 20, 0, 0), new Date(2026, 11, 20, 23, 59)]) {
      expect(groupsOf(files, now)).toEqual([
        ["過去 7 天", ["第 7 天.md"]],
        ["本月", ["第 8 天.md"]],
      ]);
    }
  });

  test("this month starts on the 1st", () => {
    expect(
      groupsOf(
        [
          file("月初.md", new Date(2026, 11, 1, 0, 0)),
          file("上個月底.md", new Date(2026, 10, 30, 23, 59, 59, 999)),
        ],
        new Date(2026, 11, 20),
      ),
    ).toEqual([
      ["本月", ["月初.md"]],
      ["今年", ["上個月底.md"]],
    ]);
  });

  test("early in a month, the past 7 days reach into the month before", () => {
    expect(
      groupsOf(
        [file("a.md", new Date(2026, 10, 25)), file("b.md", new Date(2026, 10, 24))],
        new Date(2026, 11, 2, 9, 0),
      ),
    ).toEqual([
      ["過去 7 天", ["a.md"]],
      ["今年", ["b.md"]],
    ]);
  });

  test("this year starts on 1 January", () => {
    expect(
      groupsOf([
        file("元旦.md", new Date(2026, 0, 1, 0, 0)),
        file("除夕.md", new Date(2025, 11, 31, 23, 59, 59, 999)),
      ]),
    ).toEqual([
      ["今年", ["元旦.md"]],
      ["更早", ["除夕.md"]],
    ]);
  });

  test("early in a year, the past 7 days reach into the year before", () => {
    expect(
      groupsOf(
        [file("a.md", new Date(2026, 11, 27)), file("b.md", new Date(2026, 11, 26))],
        new Date(2027, 0, 3, 9, 0),
      ),
    ).toEqual([
      ["過去 7 天", ["a.md"]],
      ["更早", ["b.md"]],
    ]);
  });

  test("a time ahead of the clock counts as today", () => {
    expect(groupsOf([file("a.md", new Date(2026, 11, 11, 9, 0))])).toEqual([["今天", ["a.md"]]]);
  });

  test("a note whose time is unknown comes last, among the earlier ones", () => {
    expect(
      groupsOf([
        file("未知.md", undefined),
        file("舊.md", new Date(2001, 0, 1)),
        file("新.md", new Date(2026, 11, 10, 8, 0)),
      ]),
    ).toEqual([
      ["今天", ["新.md"]],
      ["更早", ["舊.md", "未知.md"]],
    ]);
  });
});

/** The time shown on a note modified at `modified`. */
const timeOf = (modified: Date | undefined, now = NOW): string | undefined =>
  listOf([file("a.md", modified)], undefined, now).groups[0]?.notes[0]?.time;

describe("the time shown", () => {
  test("is 剛剛 until a minute has passed", () => {
    expect(timeOf(NOW)).toBe("剛剛");
    expect(timeOf(new Date(2026, 11, 10, 15, 29, 0, 1))).toBe("剛剛");
  });

  test("is whole minutes from a minute until an hour has passed", () => {
    expect(timeOf(new Date(2026, 11, 10, 15, 29, 0))).toBe("1 分鐘");
    expect(timeOf(new Date(2026, 11, 10, 15, 19, 30))).toBe("10 分鐘");
    expect(timeOf(new Date(2026, 11, 10, 14, 30, 0, 1))).toBe("59 分鐘");
  });

  test("is whole hours from an hour on, for the rest of the day", () => {
    expect(timeOf(new Date(2026, 11, 10, 14, 30))).toBe("1 小時");
    expect(timeOf(new Date(2026, 11, 10, 12, 0))).toBe("3 小時");
    expect(timeOf(new Date(2026, 11, 10, 0, 0))).toBe("15 小時");
  });

  test("is 昨天 for any time on the day before", () => {
    expect(timeOf(new Date(2026, 11, 9, 23, 59))).toBe("昨天");
    expect(timeOf(new Date(2026, 11, 9, 0, 0))).toBe("昨天");
  });

  test("just after midnight is 剛剛 within a minute, then 昨天", () => {
    const beforeMidnight = new Date(2026, 11, 9, 23, 59, 50);
    expect(timeOf(beforeMidnight, new Date(2026, 11, 10, 0, 0, 20))).toBe("剛剛");
    expect(timeOf(beforeMidnight, new Date(2026, 11, 10, 0, 5))).toBe("昨天");
  });

  test("is 昨天 on 1 January for 31 December", () => {
    expect(timeOf(new Date(2025, 11, 31, 20, 0), new Date(2026, 0, 1, 9, 0))).toBe("昨天");
  });

  test("is the month and day for the rest of this year", () => {
    expect(timeOf(new Date(2026, 11, 8, 23, 59))).toBe("12/8");
    expect(timeOf(new Date(2026, 0, 1, 0, 0))).toBe("1/1");
  });

  test("is the month and day all through the past 7 days, those of last year included", () => {
    const now = new Date(2027, 0, 3, 9, 0);
    expect(timeOf(new Date(2026, 11, 28), now)).toBe("12/28");
    expect(timeOf(new Date(2026, 11, 27, 0, 0), now)).toBe("12/27");
    expect(timeOf(new Date(2026, 11, 26, 23, 59), now)).toBe("2026/12");
  });

  test("is the year and month for the years before", () => {
    expect(timeOf(new Date(2024, 2, 15))).toBe("2024/3");
    expect(timeOf(new Date(2025, 11, 31, 23, 59))).toBe("2025/12");
  });

  test("is 剛剛 for a time ahead of the clock", () => {
    expect(timeOf(new Date(2026, 11, 10, 15, 35))).toBe("剛剛");
  });

  test("is left out when it is not known", () => {
    expect(timeOf(undefined)).toBeUndefined();
  });
});

describe("with a filter folder", () => {
  const at = new Date(2026, 11, 10, 9, 0);
  const projects = childPath(undefined, "projects");

  test("the notes are those under it at every level, in the same order and groups", () => {
    const { groups } = listOf(
      [
        file("projects/搬家/紙箱/a.md", new Date(2024, 2, 1)),
        file("projects/b.md", new Date(2026, 11, 10, 9, 30)),
        file("日誌/c.md", new Date(2026, 11, 10, 15, 0)),
        file("projects/搬家/d.md", new Date(2026, 11, 10, 14, 30)),
        file("e.md", at),
      ],
      projects,
    );
    expect(groups).toEqual([
      {
        title: "今天",
        notes: [
          { path: "projects/搬家/d.md", time: "1 小時" },
          { path: "projects/b.md", time: "6 小時" },
        ],
      },
      { title: "更早", notes: [{ path: "projects/搬家/紙箱/a.md", time: "2024/3" }] },
    ]);
  });

  test("a folder or note beside it whose name starts the same is not in it", () => {
    expect(
      pathsOf(
        [file("projects/a.md", at), file("projects-old/b.md", at), file("projects.md", at)],
        projects,
      ),
    ).toEqual(["projects/a.md"]);
  });

  test("the count is of the notes under it at every level, no other file and none in a dot folder", () => {
    const files = [
      file("projects/a.md", at),
      file("projects/搬家/b.md", new Date(2024, 2, 1)),
      file("projects/搬家/平面圖.png", at),
      file("projects/.obsidian/c.md", at),
      file("d.md", at),
    ];
    expect(listOf(files, projects).count).toBe(2);
    expect(listOf(files).count).toBe(3);
    expect(listOf(files, childPath(undefined, "空的")).count).toBe(0);
  });

  test("its path starts at 全部, the whole vault, and ends with it, however deep", () => {
    const pathOf = (filterFolder?: NotePath) => listOf([], filterFolder).path;
    const all = { name: "全部", folder: undefined };
    expect(pathOf()).toEqual([all]);
    expect(pathOf(projects)).toEqual([all, { name: "projects", folder: "projects" }]);
    expect(pathOf(childPath(projects, "搬家/2026/紙箱/第 2 箱/雜物"))).toEqual([
      all,
      { name: "projects", folder: "projects" },
      { name: "搬家", folder: "projects/搬家" },
      { name: "2026", folder: "projects/搬家/2026" },
      { name: "紙箱", folder: "projects/搬家/2026/紙箱" },
      { name: "第 2 箱", folder: "projects/搬家/2026/紙箱/第 2 箱" },
      { name: "雜物", folder: "projects/搬家/2026/紙箱/第 2 箱/雜物" },
    ]);
  });

  test("its subfolders are those right in it, in natural order, dot folders left out", () => {
    const folders = [
      "projects",
      "projects/第 10 次",
      "projects/第 2 次",
      "projects/第 2 次/照片",
      "projects/.obsidian",
      "projects-old",
      "projects-old/舊的",
      "日誌",
      ".trash",
    ].map((path) => childPath(undefined, path));
    const subfoldersOf = (filterFolder?: NotePath) =>
      noteList({ files: [], folders, filterFolder, now: NOW }).subfolders;
    expect(subfoldersOf(projects)).toEqual([
      { name: "第 2 次", folder: "projects/第 2 次" },
      { name: "第 10 次", folder: "projects/第 10 次" },
    ]);
    expect(
      subfoldersOf()
        .map(({ name }) => name)
        .toSorted(),
    ).toEqual(["projects", "projects-old", "日誌"].toSorted());
    expect(subfoldersOf(childPath(projects, "第 2 次/照片"))).toEqual([]);
  });

  test("a subfolder with no notes, or with nothing in it, is there too", () => {
    const tree: readonly VaultEntry[] = [
      {
        kind: "folder",
        name: "圖片",
        path: childPath(undefined, "圖片"),
        children: [{ kind: "file", name: "a.png", path: childPath(undefined, "圖片/a.png") }],
      },
      { kind: "folder", name: "空的", path: childPath(undefined, "空的"), children: [] },
    ];
    const { subfolders, count } = noteList({
      files: filesIn(tree),
      folders: foldersIn(tree),
      filterFolder: undefined,
      now: NOW,
    });
    expect(subfolders.map(({ name }) => name).toSorted()).toEqual(["圖片", "空的"].toSorted());
    expect(count).toBe(0);
  });
});
