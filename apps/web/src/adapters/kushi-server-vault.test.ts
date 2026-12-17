import { describe, expect, test, vi } from "vitest";
import { describeVaultContract, notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { describeCapabilitiesContract } from "@kushi/core/sync/capabilities-contract.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { createMemoryServerVault } from "@kushi/core/sync/index.ts";
import { kushiServerAdapter, kushiServerVault } from "./kushi-server-vault.ts";

describeVaultContract(async (seed) =>
  kushiServerVault(
    seed.name,
    createMemoryServerVault({ files: seed.files, folders: seed.folders ?? [] }),
  ),
);

describeCapabilitiesContract(async (seed) =>
  kushiServerAdapter(
    seed.name,
    createMemoryServerVault({ files: seed.files, folders: seed.folders ?? [] }),
  ),
);

describe("watching a vault on a Kushi server", () => {
  test("tells of the paths another device changes, and not of what this device wrote", async () => {
    const server = createMemoryServerVault({ files: { "a.md": "一" } });
    const { vault, capabilities } = kushiServerAdapter("筆記", server);
    const told: string[] = [];
    const stop = capabilities.watch?.((path) => told.push(path)) ?? panic("no watch");
    await vi.waitFor(() => expect(server.subscribers()).toBe(1));

    const read = await vault.readNote(notePath("a.md"));
    if (read._tag === "Err") return panic("a.md is not readable");
    await vault.writeNote(notePath("a.md"), "二", read.value.version);
    await vault.createNote(notePath("這台寫的.md"), "");
    await server.create(notePath("別台寫的.md"), encodeUtf8(""));

    await vi.waitFor(() => expect(told).toEqual(["別台寫的.md"]));
    stop();
    return undefined;
  });
});

describe("watching a vault while this device moves", () => {
  test("does not tell of this device's own move, nor of the links it rewrote", async () => {
    const server = createMemoryServerVault({
      files: { "舊/a.md": "一", "b.md": "見 [[a]]", "c.md": "見 [[舊/a]]" },
    });
    const { capabilities } = kushiServerAdapter("筆記", server);
    const told: string[] = [];
    const stop = capabilities.watch?.((path) => told.push(path)) ?? panic("no watch");
    await vi.waitFor(() => expect(server.subscribers()).toBe(1));

    const renamed = await (capabilities.renameWithLinks ?? panic("no rename"))(
      notePath("舊/a.md"),
      notePath("新/甲.md"),
    );
    await server.create(notePath("別台寫的.md"), encodeUtf8(""));

    expect(renamed._tag).toBe("Ok");
    await vi.waitFor(() => expect(told).toEqual(["別台寫的.md"]));
    stop();
    return undefined;
  });
});

describe("a vault whose server no longer knows the cursor", () => {
  test("is listed again from scratch", async () => {
    const server = createMemoryServerVault({ files: { "a.md": "一" } });
    const vault = kushiServerVault("筆記", server);
    await vault.listTree();

    server.forgetCursors();
    await server.create(notePath("b.md"), encodeUtf8(""));
    const tree = await vault.listTree();

    expect(tree._tag === "Ok" ? tree.value.map((node) => node.name) : tree).toEqual([
      "a.md",
      "b.md",
    ]);
  });

  test("is watched again from a new listing", async () => {
    const server = createMemoryServerVault({ files: { "a.md": "一" } });
    const { capabilities } = kushiServerAdapter("筆記", server, { reconnectWait: async () => {} });
    const told: string[] = [];
    const stop = capabilities.watch?.((path) => told.push(path)) ?? panic("no watch");
    await vi.waitFor(() => expect(server.subscribers()).toBe(1));

    server.forgetCursors();
    await vi.waitFor(() => expect(server.subscribers()).toBe(1));
    await server.create(notePath("b.md"), encodeUtf8(""));

    await vi.waitFor(() => expect(told).toContain("b.md"));
    stop();
    return undefined;
  });
});

describe("the capabilities of a vault on a Kushi server", () => {
  test("include the server's search and history", async () => {
    const server = createMemoryServerVault({ files: { "a.md": "今天天氣很好" } });
    const { capabilities } = kushiServerAdapter("筆記", server);

    const found = await (capabilities.search ?? panic("no search"))("天氣");
    const versions = await (capabilities.history ?? panic("no history")).list(notePath("a.md"));

    expect(found).toEqual(
      expect.objectContaining({ _tag: "Ok", value: [expect.objectContaining({ path: "a.md" })] }),
    );
    expect(versions._tag).toBe("Ok");
  });
});
