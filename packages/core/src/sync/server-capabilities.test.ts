import { describe, expect, test } from "vitest";
import { err } from "../lib/result/index.ts";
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
});
