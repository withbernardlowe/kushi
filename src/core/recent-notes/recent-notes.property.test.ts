import * as fc from "fast-check";
import { expect, test } from "vitest";
import { childPath, type NotePath } from "../vault/index.ts";
import {
  keptListed,
  movedNotes,
  noRecentNotes,
  openedNote,
  RECENT_LIMIT,
  type RecentNotes,
  recentToShow,
  RECENT_SHOWN,
  removedNotes,
} from "./index.ts";

/** Few enough paths that operations meet the same ones often, enough to pass the limit. */
const path = fc
  .tuple(fc.constantFrom("", "a/", "a/b/", "c/"), fc.integer({ min: 0, max: 70 }))
  .map(([folder, index]): NotePath => childPath(undefined, `${folder}${index}.md`));

const folder = fc.constantFrom("a", "a/b", "c").map((raw) => childPath(undefined, raw));

type Operation = (recent: RecentNotes) => RecentNotes;

const operation: fc.Arbitrary<Operation> = fc.oneof(
  {
    weight: 6,
    arbitrary: path.map((opened) => (recent: RecentNotes) => openedNote(recent, opened)),
  },
  fc
    .array(fc.tuple(path, path), { maxLength: 5 })
    .map((pairs) => (recent: RecentNotes) => movedNotes(recent, new Map(pairs))),
  fc.oneof(path, folder).map((gone) => (recent: RecentNotes) => removedNotes(recent, gone)),
  fc
    .uniqueArray(path, { maxLength: 60 })
    .map((listed) => (recent: RecentNotes) => keptListed(recent, new Set(listed))),
);

test("after any operations, no note is listed twice and no more than the limit", () => {
  fc.assert(
    fc.property(fc.array(operation, { maxLength: 200 }), path, (operations, current) => {
      const recent = operations.reduce((last, apply) => apply(last), noRecentNotes);
      expect(new Set(recent).size).toBe(recent.length);
      expect(recent.length).toBeLessThanOrEqual(RECENT_LIMIT);
      const shown = recentToShow(recent, current);
      expect(shown).not.toContain(current);
      expect(shown.length).toBeLessThanOrEqual(RECENT_SHOWN);
    }),
  );
});
