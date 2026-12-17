import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { err, match, panic } from "../lib/result/index.ts";
import { decodeUtf8, encodeUtf8 } from "../lib/utf8/index.ts";
import { isWithin, type NotePath, parseNotePath } from "../core/vault/index.ts";
import { createMemoryLocalFolder, type MemoryLocalFolder } from "./memory-local-folder.ts";
import { createMemoryServerVault } from "./memory-server.ts";
import { EMPTY_MIRROR_BASE, type MirrorBase, type MirrorReport, syncMirror } from "./mirror.ts";
import { type ServerVault, Unauthenticated } from "./protocol.ts";

const path = (raw: string): NotePath =>
  match(parseNotePath(raw), { Ok: ({ value }) => value, Err: () => panic(`bad path ${raw}`) });

const text = (bytes: Uint8Array): string =>
  match(decodeUtf8(bytes), { Ok: ({ value }) => value, Err: () => panic("not UTF-8") });

/** Every file on the server, its text by path. */
const serverFiles = async (server: ServerVault): Promise<Record<string, string>> => {
  const listing = await server.list();
  if (listing._tag === "Err") return panic("list failed", listing.error);
  const files: Record<string, string> = {};
  for (const entry of listing.value.entries) {
    if (entry.kind !== "file") continue;
    const read = await server.read(entry.path);
    if (read._tag === "Err") return panic("read failed", read.error);
    files[entry.path] = text(read.value.content);
  }
  return files;
};

/** The version of the file at `raw` on the server, undefined when there is none. */
const versionOn = async (server: ServerVault, raw: string): Promise<string | undefined> => {
  const listed = await server.list();
  if (listed._tag === "Err") return panic("list failed", listed.error);
  const entry = listed.value.entries.find((e) => e.path === raw);
  return entry?.kind === "file" ? entry.version : undefined;
};

/** Writes `content` over the file at `raw` on the server, as another device would. */
const writeOnServer = async (server: ServerVault, raw: string, content: string) => {
  const version = await versionOn(server, raw);
  if (version === undefined) await server.create(path(raw), encodeUtf8(content));
  else await server.write(path(raw), encodeUtf8(content), version);
};

const AT = new Date(2026, 11, 10, 9, 5);

const sync = async (
  local: MemoryLocalFolder,
  remote: ServerVault,
  base: MirrorBase,
): Promise<MirrorReport> =>
  match(await syncMirror({ local, remote, base, now: () => AT }), {
    Ok: ({ value }) => value,
    Err: ({ error }) => panic("sync failed", error),
  });

describe("a full mirror between a local folder and a vault on a server", () => {
  test("a file changed on both sides keeps the server's version, the local one goes to a conflict copy", async () => {
    const remote = createMemoryServerVault({ files: { "散步.md": "v0" } });
    const local = createMemoryLocalFolder({});
    const { base } = await sync(local, remote, EMPTY_MIRROR_BASE);

    await local.write(path("散步.md"), encodeUtf8("mine"), base.files["散步.md"]);
    await writeOnServer(remote, "散步.md", "theirs");

    const report = await sync(local, remote, base);

    const expected = { "散步.md": "theirs", "散步（Kushi 衝突 12-10 09.05）.md": "mine" };
    expect(local.files()).toEqual(expected);
    expect(await serverFiles(remote)).toEqual(expected);
    expect(report.conflictCopies).toEqual(["散步（Kushi 衝突 12-10 09.05）.md"]);
  });

  test("an attachment's conflict copy keeps its extension", async () => {
    const remote = createMemoryServerVault({ files: { "img/a.png": "v0" } });
    const local = createMemoryLocalFolder({});
    const { base } = await sync(local, remote, EMPTY_MIRROR_BASE);
    await local.write(path("img/a.png"), encodeUtf8("mine"), base.files["img/a.png"]);
    await writeOnServer(remote, "img/a.png", "theirs");

    await sync(local, remote, base);

    expect(local.files()["img/a（Kushi 衝突 12-10 09.05）.png"]).toBe("mine");
  });
});

// The property test ----------------------------------------------------------

const PATHS = ["a.md", "b.md", "d/c.md", "d/e/f.png"] as const;
/** Where moves go: the paths above, and others in folders not there yet. */
const TARGETS = [...PATHS, "g/c.md", "g/e/f.png", "h.md"] as const;
const FOLDERS = ["d", "d/e", "g", "g/e", "h"] as const;

type Side = "local" | "remote";

type Op =
  | { readonly side: Side; readonly type: "write"; readonly path: string; readonly text: string }
  | { readonly side: Side; readonly type: "delete"; readonly path: string }
  | { readonly side: Side; readonly type: "move"; readonly from: string; readonly to: string };

const sideArb = fc.constantFrom("local" as const, "remote" as const);

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({
    side: sideArb,
    type: fc.constant("write" as const),
    path: fc.constantFrom(...PATHS),
    text: fc.string({ maxLength: 6 }),
  }),
  fc.record({
    side: sideArb,
    type: fc.constant("delete" as const),
    path: fc.constantFrom(...PATHS),
  }),
  // A file renamed, or a folder renamed with what is in it. Files and
  // folders keep apart names, so no file stands where the other side has a
  // folder (a clash the mirror skips, see "kindClash").
  fc.record({
    side: sideArb,
    type: fc.constant("move" as const),
    from: fc.constantFrom(...TARGETS),
    to: fc.constantFrom(...TARGETS),
  }),
  fc.record({
    side: sideArb,
    type: fc.constant("move" as const),
    from: fc.constantFrom(...FOLDERS),
    to: fc.constantFrom(...FOLDERS),
  }),
);

/** Moves the file or folder at `from` to `to` on `side`, if it can be. */
const move = async (op: Op & { type: "move" }, local: MemoryLocalFolder, remote: ServerVault) => {
  const from = path(op.from);
  const to = path(op.to);
  if (isWithin(to, from)) return;
  if (op.side === "local") {
    await local.rename(from, to, local.hashOf(from));
  } else {
    await remote.move(from, to, { links: "keep" });
  }
};

/** Applies `op` to its side, as a user or another device would. */
const apply = async (op: Op, local: MemoryLocalFolder, remote: ServerVault) => {
  if (op.type === "move") return move(op, local, remote);
  const at = path(op.path);
  if (op.side === "local") {
    const current = local.hashOf(at);
    if (op.type === "write") await local.write(at, encodeUtf8(op.text), current);
    else if (current !== undefined) await local.deleteFile(at, current);
  } else if (op.type === "write") {
    await writeOnServer(remote, op.path, op.text);
  } else {
    const version = await versionOn(remote, op.path);
    if (version !== undefined) await remote.deleteFile(at, version);
  }
  return undefined;
};

describe("a mirror the server stops accepting the sign-in of", () => {
  test("stops the sync with Unauthenticated, rather than skipping the file", async () => {
    const memory = createMemoryServerVault({ files: { "a.md": "一" } });
    const remote: ServerVault = { ...memory, read: async () => err(new Unauthenticated()) };

    const synced = await syncMirror({
      local: createMemoryLocalFolder({}),
      remote,
      base: EMPTY_MIRROR_BASE,
      now: () => AT,
    });

    expect(synced).toEqual(err(new Unauthenticated()));
  });
});

describe("the full mirror, whatever both sides do in between", () => {
  test("after a sync both sides hold the same files, and no side's change is lost", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.array(opArb, { maxLength: 8 }), { minLength: 1, maxLength: 4 }),
        async (rounds) => {
          const local = createMemoryLocalFolder({});
          const remote = createMemoryServerVault({ files: {} });
          let base = EMPTY_MIRROR_BASE;
          for (const ops of rounds) {
            const before = local.files();
            for (const op of ops) await apply(op, local, remote);
            const sideFiles = { local: local.files(), remote: await serverFiles(remote) };

            ({ base } = await sync(local, remote, base));

            const after = local.files();
            expect(await serverFiles(remote)).toEqual(after);
            // Every file a side holds right before the sync, changed since
            // the last one, is somewhere afterwards: at its path or in a copy.
            const values = Object.values(after);
            for (const side of ["local", "remote"] as const) {
              for (const [at, content] of Object.entries(sideFiles[side])) {
                if (before[at] === content) continue;
                expect(values).toContain(content);
              }
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

test("a sync tells how many of the files it looks at it has gone through", async () => {
  const remote = createMemoryServerVault({ files: { "a.md": "a", "b.md": "b", "c.png": "c" } });
  const local = createMemoryLocalFolder({});
  const progress: [number, number][] = [];

  await syncMirror({
    local,
    remote,
    base: EMPTY_MIRROR_BASE,
    now: () => AT,
    onProgress: (done, total) => progress.push([done, total]),
  });

  expect(progress).toEqual([
    [0, 3],
    [1, 3],
    [2, 3],
    [3, 3],
  ]);
});
