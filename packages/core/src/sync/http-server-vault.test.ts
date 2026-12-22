// What the HTTP client puts on the wire that the protocol contract cannot
// see: the server takes an upload either way within 32 MB.
import { describe, expect, test } from "vitest";
import { notePath } from "../core/vault/vault-contract.ts";
import { encodeUtf8 } from "../lib/utf8/index.ts";
import { createHttpServerVault, type HttpInit, HASH_HEADER } from "./http-server-vault.ts";

/** A client whose server answers every request as a successful write, and the requests it got. */
const recording = (hash?: (content: Uint8Array<ArrayBuffer>) => Promise<string>) => {
  const sent: HttpInit[] = [];
  const server = createHttpServerVault({
    server: "https://kushi.test",
    vault: "v",
    accessToken: async () => "token",
    fetch: async (_url, init) => {
      sent.push(init);
      return {
        status: 201,
        headers: { get: () => null },
        arrayBuffer: async () => new ArrayBuffer(0),
        json: async () => ({ version: "1", hash: "h" }),
      };
    },
    ...(hash === undefined ? {} : { hash }),
  });
  return { server, sent };
};

describe("uploads", () => {
  test("say the SHA-256 of what they send in Kushi-Hash, creating and writing", async () => {
    const { server, sent } = recording();

    await server.create(notePath("a.md"), encodeUtf8("abc"));
    await server.write(notePath("b.png"), encodeUtf8(""), "1");

    // SHA-256 of "abc" and of nothing, from Node's `crypto.createHash("sha256")`.
    expect(sent.map((init) => init.headers[HASH_HEADER])).toEqual([
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    ]);
  });

  test("are hashed by the hash function given, when there is one", async () => {
    const { server, sent } = recording(async (content) => `hashed ${content.byteLength} bytes`);

    await server.create(notePath("a.pdf"), new Uint8Array(5));

    expect(sent[0]?.headers[HASH_HEADER]).toBe("hashed 5 bytes");
  });
});

describe("the file list", () => {
  test("of a server that keeps no modification times is read without them", async () => {
    const entry = { kind: "file", path: "a.md", version: "1", hash: "h" };
    const server = createHttpServerVault({
      server: "https://kushi.test",
      vault: "v",
      accessToken: async () => "token",
      fetch: async () => ({
        status: 200,
        headers: { get: () => null },
        arrayBuffer: async () => new ArrayBuffer(0),
        json: async () => ({ entries: [entry], cursor: "0" }),
      }),
    });

    expect(await server.list()).toEqual({ _tag: "Ok", value: { entries: [entry], cursor: "0" } });
  });
});
