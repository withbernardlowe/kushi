import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { conflictCopyName, isConflictCopyName } from "./conflict-copy.ts";

/** 10 December, 09:05, in local time. */
const at = new Date(2026, 11, 10, 9, 5);

describe("a conflict copy's file name", () => {
  test("puts the local month, day and time after the note's name, before .md", () => {
    expect(conflictCopyName("散步.md", at, new Set())).toBe("散步（Kushi 衝突 12-10 09.05）.md");
  });

  test("uses the time of day as the computer shows it, on a 24-hour clock", () => {
    expect(conflictCopyName("a.md", new Date(2026, 0, 2, 23, 59), new Set())).toBe(
      "a（Kushi 衝突 01-02 23.59）.md",
    );
  });

  test("adds a number when that name is taken, counting up from 2", () => {
    const taken = new Set([
      "散步（Kushi 衝突 12-10 09.05）.md",
      "散步（Kushi 衝突 12-10 09.05 2）.md",
    ]);
    expect(conflictCopyName("散步.md", at, taken)).toBe("散步（Kushi 衝突 12-10 09.05 3）.md");
  });

  test("never gives a name that is taken, and always ends in .md", () => {
    const date = fc.date({
      min: new Date(2000, 0, 1),
      max: new Date(2100, 0, 1),
      noInvalidDate: true,
    });
    const name = fc.string({ minLength: 1 }).map((base) => `${base}.md`);
    fc.assert(
      fc.property(name, date, fc.nat({ max: 5 }), (note, when, extra) => {
        // Taken: every name this function could give first, plus ones like them.
        const taken = new Set<string>();
        for (let count = 0; count < extra; count += 1) {
          taken.add(conflictCopyName(note, when, taken));
        }
        taken.add(note);
        const copy = conflictCopyName(note, when, taken);
        expect(taken.has(copy)).toBe(false);
        expect(copy.endsWith(".md")).toBe(true);
      }),
    );
  });
});

describe("telling a note's conflict copy by its name", () => {
  test("knows the copies of the note, numbered ones too", () => {
    expect(isConflictCopyName("散步（Kushi 衝突 12-10 09.05）.md", "散步.md")).toBe(true);
    expect(isConflictCopyName("散步（Kushi 衝突 12-10 09.05 12）.md", "散步.md")).toBe(true);
  });

  test("takes no other note for one", () => {
    expect(isConflictCopyName("散步.md", "散步.md")).toBe(false);
    expect(isConflictCopyName("散步二（Kushi 衝突 12-10 09.05）.md", "散步.md")).toBe(false);
    expect(isConflictCopyName("散步（舊）.md", "散步.md")).toBe(false);
    // A copy of the copy is not one of the note itself.
    expect(
      isConflictCopyName("散步（Kushi 衝突 12-10 09.05）（Kushi 衝突 12-11 10.00）.md", "散步.md"),
    ).toBe(false);
  });
});
