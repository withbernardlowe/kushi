import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { err, panic } from "../lib/result/index.ts";
import { decodeUtf8, encodeUtf8 } from "../lib/utf8/index.ts";
import { notePath } from "../core/vault/vault-contract.ts";
import { createMemoryServerVault } from "./memory-server.ts";
import { Forbidden } from "./protocol.ts";
import { serverCapabilities } from "./server-capabilities.ts";

describe("the capabilities of a vault on a Kushi server", () => {
  test("search finds notes on the server", async () => {
    const server = createMemoryServerVault({ files: { "日記.md": "今天天氣很好" } });

    const found = await serverCapabilities(server).search?.("天氣");

    expect(found).toEqual({
      _tag: "Ok",
      value: [{ path: "日記.md", count: 1, matches: [{ line: 1, text: "今天天氣很好" }] }],
    });
  });

  test("a search the server refuses fails with VaultAccessFailed", async () => {
    const server = createMemoryServerVault({ files: {} });
    const refusing = { ...server, search: async () => err(new Forbidden()) };

    const found = await serverCapabilities(refusing).search?.("天氣");

    expect(found).toEqual(
      err(expect.objectContaining({ _tag: "VaultAccessFailed", cause: new Forbidden() })),
    );
  });

  describe("history", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const must = <T>(result: { _tag: "Ok"; value: T } | { _tag: "Err"; error: unknown }): T =>
      result._tag === "Ok" ? result.value : panic("expected Ok", result.error);

    const textOf = async (server: ReturnType<typeof createMemoryServerVault>, raw: string) => {
      const read = await server.read(notePath(raw));
      if (read._tag === "Err") return panic("no file", read.error);
      const text = decodeUtf8(read.value.content);
      return text._tag === "Ok" ? text.value : panic("not text");
    };

    test("lists a note's versions, newest first, and restores one at the version expected", async () => {
      const server = createMemoryServerVault({ files: { "a.md": "好的" } });
      const listed = must(await server.list()).entries[0];
      const before = listed?.kind === "file" ? listed.version : panic("no file");
      vi.setSystemTime(Date.now() + 11 * 60 * 1000);
      const written = must(await server.write(notePath("a.md"), encodeUtf8("改壞的"), before));
      const history = serverCapabilities(server).history ?? panic("no history");

      const versions = await history.list(notePath("a.md"));
      const [, good] = versions._tag === "Ok" ? versions.value : [];
      const restored = await history.restore(notePath("a.md"), good?.id ?? "", {
        token: written.version,
      });

      expect(versions._tag === "Ok" && versions.value.map((version) => version.savedAt)).toEqual([
        Date.now(),
        Date.now() - 11 * 60 * 1000,
      ]);
      expect(restored._tag).toBe("Ok");
      expect(await textOf(server, "a.md")).toBe("好的");
    });

    test("restoring over a note changed since fails with ChangedOutside", async () => {
      const server = createMemoryServerVault({ files: { "a.md": "一" } });
      const history = serverCapabilities(server).history ?? panic("no history");
      const versions = await history.list(notePath("a.md"));
      const [only] = versions._tag === "Ok" ? versions.value : [];

      const restored = await history.restore(notePath("a.md"), only?.id ?? "", { token: "stale" });

      expect(restored).toEqual(
        err(expect.objectContaining({ _tag: "ChangedOutside", path: "a.md" })),
      );
    });

    test("the history of a note that is not there fails with FileNotFound", async () => {
      const server = createMemoryServerVault({ files: {} });

      const versions = await serverCapabilities(server).history?.list(notePath("a.md"));

      expect(versions).toEqual(err(expect.objectContaining({ _tag: "FileNotFound" })));
    });
  });
});
