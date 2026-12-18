// The sync protocol against the real Worker, over HTTP: the same contract
// the in-memory server passes, through the client the app and the CLI use.
// Plus what only HTTP has: the protocol version each request claims, and
// attachments stored in R2 once per content.
import { exports as worker, env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { panic } from "@kushi/core/lib/result/index.ts";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import {
  API_VERSION_HEADER,
  apiPaths,
  createHttpServerVault,
  type ErrorBody,
  HASH_HEADER,
} from "@kushi/core/sync/http-server-vault.ts";
import { sha256Hex } from "@kushi/core/lib/sha256/index.ts";
import { describeProtocolContract, type ProtocolSeed } from "@kushi/core/sync/protocol-contract.ts";
import {
  API_VERSION,
  Forbidden,
  IncompatibleApiVersion,
  ServerFailed,
  type ServerVault,
  TooLarge,
  Unauthenticated,
} from "@kushi/core/sync/protocol.ts";
import {
  authorize,
  type Browser,
  CLI,
  createVault,
  grantDirectly,
  grantIdOf,
  ORIGIN,
  routeFetchToWorker,
  signedInOwner,
} from "../oauth/testing.ts";
import { workerSockets } from "../vault/testing.ts";

let owner: Browser;
let token = "";
let accountId = "";

beforeAll(async () => {
  routeFetchToWorker();
  owner = await signedInOwner();
  token = (await authorize(owner, { access: "write", vaults: "all" })).access_token;
  accountId = token.split(":")[0] ?? panic("Not a token of the provider");
});

beforeEach(() => {
  routeFetchToWorker();
});

/** Access tokens last an hour; a device gets a new one this long after the last. */
const TOKEN_REFRESHED_AFTER_MS = 50 * 60 * 1000;

/**
 * A device: the access tokens of one grant, the way the vault's history
 * tells devices apart. When the clock has moved past a token's lifetime
 * (the history tests fake it a month ahead), it signs in again: as a new
 * grant, as the old one has expired too.
 */
const device = (first: string) => {
  let current = first;
  let issuedAt = Date.now();
  return async (): Promise<string> => {
    if (Math.abs(Date.now() - issuedAt) > TOKEN_REFRESHED_AFTER_MS) {
      current = (await grantDirectly(accountId, { access: "write", vaults: "all" })).access_token;
      issuedAt = Date.now();
    }
    return current;
  };
};

/** The vault each client opened talks to. */
const vaultOf = new WeakMap<ServerVault, string>();

const client = (
  vault: string,
  apiVersion?: number,
  accessToken: () => Promise<string> = device(token),
): ServerVault => {
  const server = createHttpServerVault({
    server: ORIGIN,
    vault,
    accessToken,
    fetch: async (url, init) => worker.default.fetch(url, init),
    openSocket: workerSockets,
    ...(apiVersion === undefined ? {} : { apiVersion }),
  });
  vaultOf.set(server, vault);
  return server;
};

const must = <T>(result: { _tag: "Ok"; value: T } | { _tag: "Err"; error: unknown }): T =>
  result._tag === "Ok" ? result.value : panic("expected Ok", result.error);

const bytes = (content: string | Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> =>
  typeof content === "string" ? encodeUtf8(content) : content;

/**
 * A fresh vault holding `seed`, put there inside its object (a contract
 * seeds a thousand files; over HTTP that takes seconds).
 */
const open = async (seed: ProtocolSeed): Promise<ServerVault> => {
  const id = await createVault(token, crypto.randomUUID());
  await runInDurableObject(env.VAULT.get(env.VAULT.idFromName(id)), async (vault) => {
    for (const folder of seed.folders ?? []) must(vault.createFolder(notePath(folder)));
    for (const [path, content] of Object.entries(seed.files)) {
      must(await vault.create(notePath(path), bytes(content)));
    }
  });
  return client(id);
};

describeProtocolContract(open, {
  anotherDevice: async (server) => {
    const tokens = await grantDirectly(accountId, { access: "write", vaults: "all" });
    const vault = vaultOf.get(server) ?? panic("Not a vault this test opened");
    return client(vault, undefined, device(tokens.access_token));
  },
  limits: env.TEST_SIZE_LIMITS ?? panic("vitest.config.ts sets TEST_SIZE_LIMITS"),
});

describe("over HTTP", () => {
  test("a server failing on a request (5xx) reaches the client as ServerFailed, not out of reach", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const failing = createHttpServerVault({
      server: ORIGIN,
      vault,
      accessToken: device(token),
      fetch: async (url, init) =>
        init.method === "PUT"
          ? new Response("Internal Server Error", { status: 502 })
          : worker.default.fetch(url, init),
    });

    const created = await failing.create(notePath("a.md"), encodeUtf8("a"));

    expect(created._tag === "Err" ? created.error : undefined).toEqual(new ServerFailed(502));
  });

  test("a client speaking a protocol version this server does not is refused, with the server's version", async () => {
    const vault = await createVault(token, crypto.randomUUID());

    const listed = await client(vault, API_VERSION + 1).list();

    expect(listed._tag === "Err" ? listed.error : undefined).toEqual(
      new IncompatibleApiVersion(API_VERSION, API_VERSION + 1),
    );
  });

  test("a request without a token is unauthenticated (401)", async () => {
    const vault = await createVault(token, crypto.randomUUID());

    const listed = await client(vault, undefined, async () => "").list();

    expect(listed._tag === "Err" ? listed.error : undefined).toEqual(new Unauthenticated());
  });

  test("a request with a revoked token is unauthenticated (401)", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const tokens = await authorize(owner, { access: "read", vaults: "all" }, CLI);
    await owner.send(`/auth/grants/${grantIdOf(tokens)}`, { method: "DELETE" });

    const listed = await client(vault, undefined, async () => tokens.access_token).list();

    expect(listed._tag === "Err" ? listed.error : undefined).toEqual(new Unauthenticated());
  });

  test("a vault the token was not given is forbidden (403)", async () => {
    const given = await createVault(token, crypto.randomUUID());
    const other = await createVault(token, crypto.randomUUID());
    const { access_token: one } = await authorize(owner, { access: "write", vaults: [given] });

    const listed = await client(other, undefined, async () => one).list();

    expect(listed._tag === "Err" ? listed.error : undefined).toEqual(new Forbidden());
  });

  test("a cursor this vault never gave is gone (410, cursor_expired)", async () => {
    const vault = await createVault(token, crypto.randomUUID());

    const response = await worker.default.fetch(`${ORIGIN}/api/vaults/${vault}/changes?cursor=99`, {
      headers: { Authorization: `Bearer ${token}`, "Kushi-Api-Version": String(API_VERSION) },
    });

    expect(response.status).toBe(410);
    expect(await response.json()).toEqual({ error: "cursor_expired" });
  });
});

describe("attachments", () => {
  test("go to R2 once per content, however many files hold it, and read back the same", async () => {
    const image = crypto.getRandomValues(new Uint8Array(4096));
    const server = await open({ files: {} });
    const before = (await env.ATTACHMENTS.list()).objects.length;

    const first = must(await server.create(notePath("附件/a.png"), image));
    must(await server.create(notePath("另一個/a 的副本.png"), image.slice()));

    expect((await env.ATTACHMENTS.list()).objects.length).toBe(before + 1);
    expect(await env.ATTACHMENTS.head(first.hash)).not.toBeNull();
    expect(must(await server.read(notePath("另一個/a 的副本.png"))).content).toEqual(image);
  });

  test("a note that is not UTF-8 is kept byte for byte", async () => {
    const latin1 = new Uint8Array([0x63, 0x61, 0x66, 0xe9]);
    const server = await open({ files: { "latin1.md": latin1 } });

    expect(must(await server.read(notePath("latin1.md"))).content).toEqual(latin1);
  });
});

describe("uploads without a Kushi-Hash", () => {
  const limits = env.TEST_SIZE_LIMITS ?? panic("vitest.config.ts sets TEST_SIZE_LIMITS");
  /** An attachment over the limit for uploads without a hash, but within an attachment's. */
  const unhashedTooLarge = () => crypto.getRandomValues(new Uint8Array(limits.unhashedUpload + 1));

  const put = async (vault: string, path: string, body: Uint8Array, headers = {}) =>
    worker.default.fetch(`${ORIGIN}${apiPaths.file(vault, path)}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        [API_VERSION_HEADER]: String(API_VERSION),
        "If-None-Match": "*",
        ...headers,
      },
      body,
    });

  test("over their own limit are too large (413), saying to send the hash", async () => {
    const vault = await createVault(token, crypto.randomUUID());

    const response = await put(vault, "附件/a.pdf", unhashedTooLarge());

    expect(response.status).toBe(413);
    const body = await response.json<ErrorBody>();
    expect({ error: body.error, limit: body.limit }).toEqual({
      error: "too_large",
      limit: limits.unhashedUpload,
    });
    expect(body.message).toContain(HASH_HEADER);
  });

  test("over their own limit reach the client as TooLarge, with that limit", async () => {
    const server = await open({ files: {} });

    const created = await server.create(notePath("附件/a.pdf"), unhashedTooLarge());

    expect(created._tag === "Err" ? created.error : undefined).toEqual(
      new TooLarge(notePath("附件/a.pdf"), limits.unhashedUpload),
    );
  });

  test("the same upload with a Kushi-Hash is taken", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const content = unhashedTooLarge();

    const response = await put(vault, "附件/a.pdf", content, {
      [HASH_HEADER]: sha256Hex(content),
    });

    expect(response.status).toBe(201);
  });
});
