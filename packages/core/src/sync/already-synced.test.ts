import { describe, expect, test } from "vitest";
import { err, ok } from "../lib/result/index.ts";
import { sha256Hex } from "../lib/sha256/index.ts";
import { encodeUtf8 } from "../lib/utf8/index.ts";
import { FileNotFound } from "../core/vault/index.ts";
import { notePath } from "../core/vault/vault-contract.ts";
import { alreadySynced as alreadySyncedWith, filesBehind } from "./already-synced.ts";
import type { MirrorBase } from "./mirror.ts";
import { type ChangeEvent, type ServerVault, ServerUnreachable } from "./protocol.ts";

const hashOf = (text: string) => sha256Hex(encodeUtf8(text));

/** A server that holds `files` now, and counts the reads. */
const holding = (files: Record<string, string>) => {
  let reads = 0;
  const server: Pick<ServerVault, "read"> = {
    read: async (path) => {
      reads += 1;
      const text = files[path];
      if (text === undefined) return err(new FileNotFound(path));
      return ok({ content: encodeUtf8(text), version: "9", hash: hashOf(text) });
    },
  };
  return { server, reads: () => reads };
};

const synced = (files: Record<string, string>, folders: readonly string[] = []): MirrorBase => ({
  files: Object.fromEntries(Object.entries(files).map(([path, text]) => [path, hashOf(text)])),
  folders,
});

const alreadySynced = (server: Pick<ServerVault, "read">, base: MirrorBase, change: ChangeEvent) =>
  alreadySyncedWith(server, base, new Set(), change);

const write = (path: string, text: string): ChangeEvent => ({
  type: "write",
  path: notePath(path),
  version: "1",
  hash: hashOf(text),
  reason: "edit",
});
const create = (path: string, text: string): ChangeEvent => ({
  type: "create",
  entry: { kind: "file", path: notePath(path), version: "1", hash: hashOf(text) },
});
const createFolder = (path: string): ChangeEvent => ({
  type: "create",
  entry: { kind: "folder", path: notePath(path) },
});
const remove = (path: string): ChangeEvent => ({ type: "delete", path: notePath(path) });

describe("whether the folder has a pushed change already", () => {
  test("a write or a new file with the content synced is, without asking the server", async () => {
    const { server, reads } = holding({});
    const state = synced({ "a.md": "甲" });

    expect(await alreadySynced(server, state, write("a.md", "甲"))).toBe(true);
    expect(await alreadySynced(server, state, create("a.md", "甲"))).toBe(true);
    expect(reads()).toBe(0);
  });

  test("a deletion is when the file is not in the sync state", async () => {
    const { server, reads } = holding({});

    expect(await alreadySynced(server, synced({}), remove("a.md"))).toBe(true);
    expect(reads()).toBe(0);
    expect(await alreadySynced(server, synced({ "a.md": "甲" }), remove("a.md"))).toBe(false);
  });

  test("other content is only when the server has what was synced by now", async () => {
    const state = synced({ "a.md": "第二版" });
    const late = holding({ "a.md": "第二版" });
    const newer = holding({ "a.md": "第三版" });

    for (const change of [write("a.md", "第一版"), remove("a.md")]) {
      expect(await alreadySynced(late.server, state, change)).toBe(true);
      expect(await alreadySynced(newer.server, state, change)).toBe(false);
    }
  });

  test("a late write to a file since deleted, here and there, is", async () => {
    expect(await alreadySynced(holding({}).server, synced({}), write("a.md", "甲"))).toBe(true);
    expect(
      await alreadySynced(holding({ "a.md": "甲" }).server, synced({}), write("a.md", "甲")),
    ).toBe(false);
  });

  test("a folder made or removed is when the sync state has it so", async () => {
    const { server } = holding({});

    expect(await alreadySynced(server, synced({}, ["工作"]), createFolder("工作"))).toBe(true);
    expect(await alreadySynced(server, synced({}), createFolder("工作"))).toBe(false);
    expect(await alreadySynced(server, synced({}), remove("工作"))).toBe(true);
    expect(await alreadySynced(server, synced({}, ["工作"]), remove("工作"))).toBe(false);
  });

  test("a name in NFD is the same as in NFC", async () => {
    const { server, reads } = holding({});
    const state = synced({ "caf\u00e9.md": "甲" });

    expect(await alreadySynced(server, state, write("cafe\u0301.md", "甲"))).toBe(true);
    expect(reads()).toBe(0);
  });

  test("not certain, it is not: the server out of reach, a file the last sync left, a move", async () => {
    const offline: Pick<ServerVault, "read"> = {
      read: async () => err(new ServerUnreachable("offline")),
    };
    const { server } = holding({ "b.md": "甲" });
    const move: ChangeEvent = {
      type: "moveFile",
      from: notePath("a.md"),
      to: notePath("b.md"),
    };

    expect(await alreadySynced(offline, synced({ "a.md": "甲" }), write("a.md", "乙"))).toBe(false);
    expect(await alreadySyncedWith(server, synced({}), new Set(["x"]), remove("x"))).toBe(false);
    expect(await alreadySynced(server, synced({ "b.md": "甲" }), move)).toBe(false);
  });
});

test("how many files are behind is told by the last change of each, folders not counted", () => {
  const base = synced({ "a.md": "二", "b.md": "乙", "c.md": "丙" }, ["工作"]);

  expect(
    filesBehind(base, [
      // Saved twice, and synced as it is now.
      write("a.md", "一"),
      write("a.md", "二"),
      write("b.md", "乙改"),
      remove("c.md"),
      create("d.md", "丁"),
      write("d.md", "丁改"),
      createFolder("生活"),
      remove("工作"),
    ]),
  ).toBe(3);
});
