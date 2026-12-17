import { describe, expect, test, vi } from "vitest";
import { err, panic } from "../lib/result/index.ts";
import { encodeUtf8 } from "../lib/utf8/index.ts";
import { notePath } from "../core/vault/vault-contract.ts";
import { followChanges } from "./follow-changes.ts";
import { createMemoryServerVault } from "./memory-server.ts";
import { type ChangeEvent, Forbidden, type ServerVault, ServerUnreachable } from "./protocol.ts";

const unwrap = <T>(result: { _tag: "Ok"; value: T } | { _tag: "Err"; error: unknown }): T =>
  result._tag === "Ok" ? result.value : panic("expected Ok", result.error);

const folderCreated = (path: string): ChangeEvent => ({
  type: "create",
  entry: { kind: "folder", path: notePath(path) },
});

/** A wait before connecting again that the test ends when it chooses. */
const heldWait = () => {
  const waiting: (() => void)[] = [];
  return {
    wait: () => new Promise<void>((resolve) => waiting.push(resolve)),
    waiting: () => waiting.length,
    release: () => waiting.splice(0).forEach((resolve) => resolve()),
  };
};

describe("following a vault's changes", () => {
  test("hands on each change as the server pushes it", async () => {
    const server = createMemoryServerVault({ files: {} });
    const { cursor } = unwrap(await server.list());
    const seen: ChangeEvent[] = [];

    const stop = followChanges(server, cursor, (changes) => seen.push(...changes.changes), {
      wait: async () => undefined,
    });
    unwrap(await server.create(notePath("a.md"), encodeUtf8("一")));

    await vi.waitFor(() => expect(seen.map((event) => event.type)).toEqual(["create"]));
    stop();
  });

  test("after the connection drops, connects again from the last cursor and misses nothing", async () => {
    const server = createMemoryServerVault({ files: {} });
    const { cursor } = unwrap(await server.list());
    const held = heldWait();
    const seen: ChangeEvent[] = [];
    const stop = followChanges(server, cursor, (changes) => seen.push(...changes.changes), held);
    unwrap(await server.createFolder(notePath("一")));
    await vi.waitFor(() => expect(seen).toEqual([folderCreated("一")]));

    server.dropConnections();
    await vi.waitFor(() => expect(held.waiting()).toBe(1));
    unwrap(await server.createFolder(notePath("二")));
    held.release();

    await vi.waitFor(() => expect(seen).toEqual([folderCreated("一"), folderCreated("二")]));
    unwrap(await server.createFolder(notePath("三")));
    await vi.waitFor(() =>
      expect(seen).toEqual([folderCreated("一"), folderCreated("二"), folderCreated("三")]),
    );
    stop();
  });

  test("a server that cannot be reached is tried again", async () => {
    const server = createMemoryServerVault({ files: {} });
    const { cursor } = unwrap(await server.list());
    let refusals = 1;
    const flaky: ServerVault = {
      ...server,
      subscribe: async (from, listener) => {
        if (refusals === 0) return server.subscribe(from, listener);
        refusals -= 1;
        return err(new ServerUnreachable("offline"));
      },
    };
    const held = heldWait();
    const seen: ChangeEvent[] = [];
    const stop = followChanges(flaky, cursor, (changes) => seen.push(...changes.changes), held);
    await vi.waitFor(() => expect(held.waiting()).toBe(1));

    unwrap(await server.createFolder(notePath("一")));
    held.release();

    await vi.waitFor(() => expect(seen).toEqual([folderCreated("一")]));
    stop();
  });

  test("a refusal that trying again would not change stops following, and says why", async () => {
    const server = createMemoryServerVault({ files: {} });
    const refused: ServerVault = { ...server, subscribe: async () => err(new Forbidden()) };
    const failed = vi.fn<(error: unknown) => void>();
    const wait = vi.fn<() => Promise<void>>(async () => undefined);

    followChanges(refused, "0", () => undefined, { wait, failed });

    await vi.waitFor(() => expect(failed).toHaveBeenCalledWith(new Forbidden()));
    expect(wait).not.toHaveBeenCalled();
  });

  test("hands on nothing once stopped", async () => {
    const server = createMemoryServerVault({ files: {} });
    const { cursor } = unwrap(await server.list());
    const seen: ChangeEvent[] = [];
    const stop = followChanges(server, cursor, (changes) => seen.push(...changes.changes), {
      wait: async () => undefined,
    });
    const other: ChangeEvent[] = [];
    const stillFollowing = followChanges(server, cursor, (c) => other.push(...c.changes), {
      wait: async () => undefined,
    });

    stop();
    unwrap(await server.createFolder(notePath("一")));

    await vi.waitFor(() => expect(other).toHaveLength(1));
    expect(seen).toEqual([]);
    stillFollowing();
  });
});
