import { describe, expect, test } from "vitest";
import { panic } from "../lib/result/index.ts";
import { decodeUtf8, encodeUtf8 } from "../lib/utf8/index.ts";
import { notePath } from "../core/vault/vault-contract.ts";
import { createMemoryServerVault, type MemoryServerSeed } from "./memory-server.ts";
import type { ListEntry, ServerVault } from "./protocol.ts";
import { createRelinkLog, writeRedoingRelinks } from "./relinks.ts";

const unwrap = <T>(result: { _tag: "Ok"; value: T } | { _tag: "Err"; error: unknown }): T =>
  result._tag === "Ok" ? result.value : panic("expected Ok", result.error);

/**
 * A client following `server`'s change log, as the app's adapter does,
 * and a second device writing to the same server.
 */
const clientOf = async (seed: MemoryServerSeed, now: () => number = Date.now) => {
  const server = createMemoryServerVault(seed, { now });
  const log = createRelinkLog();
  const listed = unwrap(await server.list());
  let entries: ListEntry[] = log.follow(listed.entries, []);
  let cursor = listed.cursor;
  const catchUp = async () => {
    const changes = unwrap(await server.changesSince(cursor));
    entries = log.follow(entries, changes.changes);
    cursor = changes.cursor;
  };
  const versionOf = (raw: string) => {
    const entry = entries.find((each) => each.path === raw);
    return entry?.kind === "file" ? entry.version : panic(`no file at ${raw}`);
  };
  const write = (raw: string, text: string, expected: string) =>
    writeRedoingRelinks(server, log, catchUp, { path: notePath(raw), text, expected });
  return { server, write, versionOf };
};

const textOn = async (server: ServerVault, raw: string) =>
  unwrap(decodeUtf8(unwrap(await server.read(notePath(raw))).content));

const rename = async (server: ServerVault, from: string, to: string) =>
  unwrap(await server.move(notePath(from), notePath(to), { links: "rewrite" }));

describe("writing a note the server rewrote links in meanwhile", () => {
  test("makes the same rewrite on the text sent and writes it, no conflict", async () => {
    const { server, write, versionOf } = await clientOf({
      files: { "想法.md": "", "a.md": "見 [[想法]]" },
    });
    const base = versionOf("a.md");
    await rename(server, "想法.md", "靈感.md");

    unwrap(await write("a.md", "見 [[想法]]，新寫的", base));

    expect(await textOn(server, "a.md")).toBe("見 [[靈感]]，新寫的");
  });

  test("a change typed elsewhere in between is still a conflict", async () => {
    const { server, write, versionOf } = await clientOf({
      files: { "想法.md": "", "a.md": "見 [[想法]]" },
    });
    const base = versionOf("a.md");
    const edited = unwrap(
      await server.write(notePath("a.md"), encodeUtf8("見 [[想法]] 手機"), base),
    );
    await rename(server, "想法.md", "靈感.md");

    const written = await write("a.md", "見 [[想法]]，新寫的", base);

    expect(written._tag === "Err" && written.error._tag).toBe("VersionConflict");
    expect(edited.version).not.toBe(base);
    expect(await textOn(server, "a.md")).toBe("見 [[靈感]] 手機");
  });

  test("keeps making the rewrite on later writes of a text that still lacks it", async () => {
    const { server, write, versionOf } = await clientOf({
      files: { "想法.md": "", "a.md": "見 [[想法]]" },
    });
    const base = versionOf("a.md");
    await rename(server, "想法.md", "靈感.md");
    const first = unwrap(await write("a.md", "見 [[想法]]，一", base));

    unwrap(await write("a.md", "見 [[想法]]，一二", first.version));

    expect(await textOn(server, "a.md")).toBe("見 [[靈感]]，一二");
  });

  test("a text that has the rewrite already is written as it is", async () => {
    const { server, write, versionOf } = await clientOf({
      files: { "想法.md": "", "a.md": "見 [[想法]]" },
    });
    const base = versionOf("a.md");
    await rename(server, "想法.md", "靈感.md");
    const first = unwrap(await write("a.md", "見 [[靈感]]，一", base));

    unwrap(await write("a.md", "見 [[想法]] 是新寫的連結", first.version));

    expect(await textOn(server, "a.md")).toBe("見 [[想法]] 是新寫的連結");
  });

  test("a text with nothing but the rewrite is not written: the note keeps its version and time", async () => {
    let now = 1000;
    const { server, write, versionOf } = await clientOf(
      { files: { "想法.md": "", "a.md": "見 [[想法]]" } },
      () => now,
    );
    const base = versionOf("a.md");
    now = 2000;
    const { rewritten } = await rename(server, "想法.md", "靈感.md");
    now = 3000;

    const written = unwrap(await write("a.md", "見 [[靈感]]", base));

    expect(written).toEqual({
      version: rewritten[0]?.version,
      hash: rewritten[0]?.hash,
      modifiedAt: 1000,
    });
    const typed = unwrap(await write("a.md", "見 [[靈感]]，新寫的", written.version));
    expect(typed.modifiedAt).toBe(3000);
    expect(await textOn(server, "a.md")).toBe("見 [[靈感]]，新寫的");
  });
});
