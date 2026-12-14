import { describe, expect, test } from "vitest";
import { childPath, type NotePath } from "../vault/index.ts";
import {
  keptListed,
  movedNotes,
  noRecentNotes,
  openedNote,
  parseRecentNotes,
  type RecentNotes,
  recentToShow,
  removedNotes,
} from "./index.ts";

const path = (raw: string): NotePath => childPath(undefined, raw);

/** The notes `paths` names, opened one after another. */
const openedInTurn = (...paths: string[]): RecentNotes =>
  paths.reduce((recent, raw) => openedNote(recent, path(raw)), noRecentNotes);

describe("opening a note", () => {
  test("puts it first, the latest opened before the others", () => {
    expect(openedInTurn("a.md", "b.md", "c.md")).toEqual(["c.md", "b.md", "a.md"]);
  });

  test("a note opened again moves to the front, not listed twice", () => {
    expect(openedInTurn("a.md", "b.md", "c.md", "a.md")).toEqual(["a.md", "c.md", "b.md"]);
  });

  test("keeps the 50 opened last, the oldest dropped", () => {
    const names = Array.from({ length: 51 }, (_, index) => `${index + 1}.md`);
    const recent = openedInTurn(...names);
    expect(recent).toHaveLength(50);
    expect(recent[0]).toBe("51.md");
    expect(recent.at(-1)).toBe("2.md");
  });
});

/** Moves from each path to the one after it: `["a.md", "b.md"]` moves `a.md` to `b.md`. */
const moves = (...pairs: [string, string][]): ReadonlyMap<NotePath, NotePath> =>
  new Map(pairs.map(([from, to]) => [path(from), path(to)]));

describe("moving or renaming notes", () => {
  test("a renamed note keeps its place under its new path", () => {
    const recent = openedInTurn("a.md", "b.md", "c.md");
    expect(movedNotes(recent, moves(["b.md", "日記/b2.md"]))).toEqual([
      "c.md",
      "日記/b2.md",
      "a.md",
    ]);
  });

  test("a folder's move moves every note in it", () => {
    const recent = openedInTurn("工作/a.md", "b.md", "工作/會議/c.md");
    const folder = moves(
      ["工作/a.md", "封存/工作/a.md"],
      ["工作/會議/c.md", "封存/工作/會議/c.md"],
    );
    expect(movedNotes(recent, folder)).toEqual(["封存/工作/會議/c.md", "b.md", "封存/工作/a.md"]);
  });

  test("a note moved onto a path already listed is listed once, where it was the latest", () => {
    const recent = openedInTurn("a.md", "b.md");
    expect(movedNotes(recent, moves(["b.md", "a.md"]))).toEqual(["a.md"]);
  });
});

describe("removing notes", () => {
  test("a deleted note is no longer listed", () => {
    const recent = openedInTurn("a.md", "b.md", "c.md");
    expect(removedNotes(recent, path("b.md"))).toEqual(["c.md", "a.md"]);
  });

  test("a deleted folder takes the notes in it, at any depth, and no other", () => {
    const recent = openedInTurn("工作/a.md", "工作們.md", "工作/會議/c.md", "d.md");
    expect(removedNotes(recent, path("工作"))).toEqual(["d.md", "工作們.md"]);
  });

  test("listing the vault again keeps only the notes it lists, in their order", () => {
    const recent = openedInTurn("a.md", "日記/b.md", "c.md", "d.md");
    const listed = new Set([path("a.md"), path("d.md"), path("c.md"), path("e.md")]);
    expect(keptListed(recent, listed)).toEqual(["d.md", "c.md", "a.md"]);
  });
});

describe("the recent notes shown", () => {
  test("are the 8 opened last, the latest first", () => {
    const names = Array.from({ length: 10 }, (_, index) => `${index + 1}.md`);
    expect(recentToShow(openedInTurn(...names), undefined)).toEqual([
      "10.md",
      "9.md",
      "8.md",
      "7.md",
      "6.md",
      "5.md",
      "4.md",
      "3.md",
    ]);
  });

  test("leave out the note open now, the next one shown in its place", () => {
    const names = Array.from({ length: 10 }, (_, index) => `${index + 1}.md`);
    expect(recentToShow(openedInTurn(...names), path("10.md"))).toEqual([
      "9.md",
      "8.md",
      "7.md",
      "6.md",
      "5.md",
      "4.md",
      "3.md",
      "2.md",
    ]);
  });
});

describe("reading what was stored", () => {
  test("reads back what was stored", () => {
    const recent = openedInTurn("a.md", "日記/b.md");
    expect(parseRecentNotes(JSON.parse(JSON.stringify(recent)))).toEqual(recent);
  });

  test.each([
    ["not a list", { a: 1 }],
    ["not JSON's list of paths", [1, null]],
  ])("reads %s as no recent notes", (_, stored) => {
    expect(parseRecentNotes(stored)).toEqual([]);
  });

  test("leaves out what is not a note's path, repeats, and what is past the limit", () => {
    const stored = [
      "a.md",
      "../b.md",
      "c.png",
      "",
      "a.md",
      ...Array.from({ length: 60 }, (_, index) => `${index}.md`),
    ];
    const recent = parseRecentNotes(stored);
    expect(recent.slice(0, 3)).toEqual(["a.md", "0.md", "1.md"]);
    expect(recent).toHaveLength(50);
  });
});
