import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { matchKey } from "../vault/match-key.ts";
import { foldersAbove, parseNotePath } from "../vault/note-path.ts";
import { type EntryKind, planImport, type SourceEntry } from "./import-plan.ts";

/** Few letters, so names collide often, in case and in Unicode form too. */
const name = fc
  .array(fc.constantFrom("a", "A", "b", ".", "é", "é", "\\", "（"), {
    minLength: 1,
    maxLength: 3,
  })
  .map((parts) => parts.join(""))
  .chain((base) => fc.constantFrom(base, `${base}.md`, `${base}.png`));

const sourceEntry: fc.Arbitrary<SourceEntry> = fc.letrec<{ entry: SourceEntry }>((tie) => ({
  entry: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    fc.record({ kind: fc.constant("file" as const), name, size: fc.nat(100) }),
    fc.record({
      kind: fc.constant("folder" as const),
      name,
      children: fc.array(tie("entry"), { maxLength: 3 }),
    }),
  ),
})).entry;

/** A vault's files and folders: every folder above a file is there too. */
const existing = fc
  .array(fc.tuple(fc.array(name, { minLength: 1, maxLength: 3 }), fc.boolean()), {
    maxLength: 6,
  })
  .map((entries) => {
    const map = new Map<string, EntryKind>();
    for (const [segments, isFile] of entries) {
      const raw = segments.join("/");
      const parsed = parseNotePath(raw);
      if (parsed._tag === "Err") continue;
      const above = foldersAbove(parsed.value);
      // A path through a file cannot be in a vault.
      if (
        above.some((folder) =>
          [...map].some(([p, k]) => k === "file" && matchKey(p) === matchKey(folder)),
        )
      ) {
        continue;
      }
      if ([...map.keys()].some((p) => matchKey(p) === matchKey(raw))) continue;
      for (const folder of above) {
        if (![...map.keys()].some((p) => matchKey(p) === matchKey(folder)))
          map.set(folder, "folder");
      }
      map.set(raw, isFile ? "file" : "folder");
    }
    return map;
  });

const exclusion = fc.constantFrom(
  () => false,
  (path: string) => path.split("/").some((segment) => segment.startsWith(".")),
  (path: string, kind: EntryKind) => kind === "folder" && path.endsWith("b"),
);

/** Every file among `entries`, by its path among them. */
const filesIn = (entries: readonly SourceEntry[], from?: string): string[] =>
  entries.flatMap((entry) => {
    const path = from === undefined ? entry.name : `${from}/${entry.name}`;
    return entry.kind === "file" ? [path] : filesIn(entry.children, path);
  });

const scenario = fc.record({
  source: fc.array(sourceEntry, { maxLength: 4 }),
  existing,
  isExcluded: exclusion,
  identicalOdds: fc.boolean(),
});

const at = new Date(2026, 11, 17, 15, 2);

describe("an import plan, for any drop and any vault", () => {
  test("never writes where the vault already has something, nor twice at one path", () => {
    fc.assert(
      fc.property(scenario, ({ source, existing: vault, isExcluded, identicalOdds }) => {
        const plan = planImport({
          source,
          target: undefined,
          excluded: { isExcluded },
          existing: vault,
          identical: { has: () => identicalOdds },
          at,
        });
        const taken = new Set([...vault.keys()].map(matchKey));
        const written = [...plan.folders, ...plan.files.map((file) => file.to)].map(matchKey);
        for (const path of written)
          expect({ path, taken: taken.has(path) }).toEqual({ path, taken: false });
        expect(new Set(written).size).toBe(written.length);
      }),
    );
  });

  test("accounts for every dropped file: written, skipped, excluded or unnamable", () => {
    fc.assert(
      fc.property(scenario, ({ source, existing: vault, isExcluded, identicalOdds }) => {
        const plan = planImport({
          source,
          target: undefined,
          excluded: { isExcluded },
          existing: vault,
          identical: { has: () => identicalOdds },
          at,
        });
        const leftOut = [...plan.excluded.map((entry) => entry.from), ...plan.unnamable];
        const accounted = new Set([
          ...plan.files.map((file) => file.from),
          ...plan.skipped.map((file) => file.from),
        ]);
        for (const from of filesIn(source)) {
          const isLeftOut = leftOut.some((out) => from === out || from.startsWith(`${out}/`));
          expect({ from, accounted: accounted.has(from) || isLeftOut }).toEqual({
            from,
            accounted: true,
          });
        }
      }),
    );
  });

  test("gives only valid vault paths, each inside a folder that is there or made first", () => {
    fc.assert(
      fc.property(scenario, ({ source, existing: vault, isExcluded, identicalOdds }) => {
        const plan = planImport({
          source,
          target: undefined,
          excluded: { isExcluded },
          existing: vault,
          identical: { has: () => identicalOdds },
          at,
        });
        const made = new Set(
          [...vault].filter(([, kind]) => kind === "folder").map(([path]) => path),
        );
        for (const folder of plan.folders) {
          expect(parseNotePath(folder)._tag).toBe("Ok");
          for (const above of foldersAbove(folder))
            expect({ above, made: made.has(above) }).toEqual({ above, made: true });
          made.add(folder);
        }
        for (const { to } of plan.files) {
          expect(parseNotePath(to)._tag).toBe("Ok");
          for (const above of foldersAbove(to))
            expect({ above, made: made.has(above) }).toEqual({ above, made: true });
        }
      }),
    );
  });
});
