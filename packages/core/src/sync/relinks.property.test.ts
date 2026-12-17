import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { panic } from "../lib/result/index.ts";
import { decodeUtf8 } from "../lib/utf8/index.ts";
import { isWithin, movedAlong, type NotePath } from "../core/vault/index.ts";
import { notePath } from "../core/vault/vault-contract.ts";
import { rewriteLinks } from "../editor/core/index.ts";
import { createMemoryServerVault } from "./memory-server.ts";
import type { ListEntry, ServerVault } from "./protocol.ts";
import { createRelinkLog, redoRelinks } from "./relinks.ts";
import { planServerMove } from "./server-move.ts";

const unwrap = <T>(result: { _tag: "Ok"; value: T } | { _tag: "Err"; error: unknown }): T =>
  result._tag === "Ok" ? result.value : panic("expected Ok", result.error);

/** Names: cases, Chinese, a space, which resolving links tells apart or not. */
const name = fc
  .array(fc.constantFrom("a", "A", "b", "日", "記", " "), { minLength: 1, maxLength: 2 })
  .map((pieces) => pieces.join("").trim() || "x");

const filePath = fc
  .tuple(fc.array(name, { maxLength: 2 }), name, fc.constantFrom(".md", ".md", ".png"))
  .map(([folders, base, extension]) => [...folders, base + extension].join("/"));

/** Paths no two of which differ only in case, nor is one a folder of another file's. */
const vaultPaths = fc
  .uniqueArray(filePath, { minLength: 1, maxLength: 8, selector: (raw) => raw.toLowerCase() })
  .filter((paths) =>
    paths.every(
      (raw) => !paths.some((other) => other.toLowerCase().startsWith(`${raw.toLowerCase()}/`)),
    ),
  );

/** What a link may name its file by in a note at `writer`: names, paths, paths from the note's folder. */
const destinations = (paths: readonly string[], writer: string): string[] => {
  const up = "../".repeat(writer.split("/").length - 1) || "./";
  return [
    ...paths.flatMap((raw) => {
      const own = raw.slice(raw.lastIndexOf("/") + 1);
      const bare = (text: string) => text.replace(/\.md$/, "");
      return [own, bare(own), raw, bare(raw), `${up}${raw}`];
    }),
    "不存在",
  ];
};

const piece = (paths: readonly string[], writer: string): fc.Arbitrary<string> =>
  fc.oneof(
    fc.constantFrom("看", " ", "\n", "\n- ", "`[[a]]`"),
    fc
      .tuple(fc.constantFrom(...destinations(paths, writer)), fc.constantFrom("[[", "![["))
      .map(([written, open]) => `${open}${written}]]`),
    fc.constantFrom(...destinations(paths, writer)).map((written) => `[說明](<${written}>)`),
  );

/** A move of a file or a folder of `paths` to another path. */
const moveIn = (paths: readonly string[]): fc.Arbitrary<{ from: string; to: string }> => {
  const folders = [
    ...new Set(paths.flatMap((raw) => (raw.includes("/") ? [raw.split("/")[0] ?? ""] : []))),
  ];
  return fc.record({
    from: fc.constantFrom(...paths, ...folders),
    to: fc.oneof(filePath, name),
  });
};

const scenario = vaultPaths
  .filter((paths) => paths.some((raw) => raw.endsWith(".md")))
  .chain((paths) => {
    const notes = paths.filter((raw) => raw.endsWith(".md"));
    return fc.record({
      paths: fc.constant(paths),
      writer: fc.constantFrom(...notes),
      moves: fc.array(moveIn(paths), { minLength: 1, maxLength: 2 }),
      texts: fc.tuple(
        ...notes.map((writer) =>
          fc.array(piece(paths, writer), { maxLength: 8 }).map((pieces) => pieces.join("")),
        ),
      ),
    });
  });

const textAt = async (server: ServerVault, path: NotePath): Promise<string> =>
  unwrap(decodeUtf8(unwrap(await server.read(path)).content));

const versionIn = (entries: readonly ListEntry[], path: NotePath): string => {
  const entry = entries.find((each) => each.path === path);
  return entry?.kind === "file" ? entry.version : panic(`no file at ${path}`);
};

describe("redoing a rename's rewrites on a note not yet sent (衝突時重做改寫連結)", () => {
  test("gives, for any text, what the server's own rewrite gave, after any moves", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async ({ paths, writer, moves, texts }) => {
        const notes = paths.filter((raw) => raw.endsWith(".md"));
        const files = Object.fromEntries(
          paths.map((raw) => [raw, raw.endsWith(".md") ? (texts[notes.indexOf(raw)] ?? "") : ""]),
        );
        const server = createMemoryServerVault({ files });
        const listed = unwrap(await server.list());
        const log = createRelinkLog();
        let entries = log.follow(listed.entries, []);
        let cursor = listed.cursor;
        let at = notePath(writer);
        const base = versionIn(entries, at);
        const original = files[writer] ?? "";
        let moved = 0;
        for (const raw of moves) {
          const from = notePath(raw.from);
          const to = notePath(raw.to);
          if (to !== from && isWithin(to, from)) continue;
          const all = entries.flatMap((entry) => (entry.kind === "file" ? [entry.path] : []));
          const after = all.map((path) => movedAlong(path, from, to).toLowerCase());
          if (new Set(after).size !== all.length) continue;
          const plan = planServerMove(all, from, to);
          const before = await Promise.all(
            all
              .filter((path) => path.endsWith(".md"))
              .map(async (path) => ({
                path,
                text: await textAt(server, path),
              })),
          );
          const result = await server.move(from, to, { links: "rewrite" });
          if (result._tag === "Err") continue;
          moved += 1;
          // The server rewrote exactly the notes rewriting every note would.
          const expected = rewriteLinks(plan, before);
          expect(result.value.rewritten.map((note) => note.path).toSorted()).toEqual(
            expected.map((note) => plan.moves.get(note.path) ?? note.path).toSorted(),
          );
          const changes = unwrap(await server.changesSince(cursor));
          entries = log.follow(entries, changes.changes);
          cursor = changes.cursor;
          at = movedAlong(at, from, to);
        }
        fc.pre(moved > 0);
        const current = versionIn(entries, at);
        const relinks = log.between(base, current) ?? panic("only rewrites came between");
        expect(redoRelinks(relinks, original)).toBe(await textAt(server, at));
      }),
    );
  });
});
