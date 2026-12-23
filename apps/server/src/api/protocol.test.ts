// The sync protocol against the real Worker, over HTTP: the same contract
// the in-memory server passes, through the client the app uses.
// Plus what only HTTP has: the protocol version each request claims, and
// attachments stored in R2 once per content.
import { exports as worker, env } from "cloudflare:workers";
import { createExecutionContext, runInDurableObject } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { panic } from "@kushi/core/lib/result/index.ts";
import { encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import { taskStorePath } from "@kushi/core/core/tasks/task-store-path.ts";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import {
  API_VERSION_HEADER,
  apiPaths,
  createHttpServerVault,
  type ErrorBody,
  HASH_HEADER,
} from "@kushi/core/sync/http-server-vault.ts";
import { sha256Hex } from "@kushi/core/lib/sha256/index.ts";
import { SIZE_LIMITS } from "@kushi/core/sync/limits.ts";
import {
  BLUE_PNG,
  describeProtocolContract,
  type ProtocolSeed,
  RED_PNG,
} from "@kushi/core/sync/protocol-contract.ts";
import {
  API_VERSION,
  CursorExpired,
  Forbidden,
  IncompatibleApiVersion,
  NoThumbnail,
  ServerFailed,
  type Report,
  type ServerVault,
  Unauthenticated,
} from "@kushi/core/sync/protocol.ts";
import type { Credential } from "../access/access.ts";
import { createIntegrationKey } from "../access/testing.ts";
import type { GrantMetadata } from "../oauth/grants.ts";
import {
  APP,
  authorize,
  type Browser,
  createVault,
  grantDirectly,
  grantIdOf,
  ORIGIN,
  routeFetchToWorker,
  signedInOwner,
} from "../oauth/testing.ts";
import { registerMcpClient } from "../mcp/testing.ts";
import { workerSockets } from "../vault/testing.ts";
import handler from "../index.ts";
import { answerApi } from "./routes.ts";
import { sha256Hex as webCryptoSha256 } from "../sha256.ts";

let owner: Browser;
let token = "";
let accountId = "";

/** How the activity log names the devices the contract writes as. */
const THIS_DEVICE = { clientName: "Kushi", device: "macOS 上的 Chrome" };
const ANOTHER_DEVICE = { clientName: "Kushi", device: "Android 上的 Chrome" };

beforeAll(async () => {
  routeFetchToWorker();
  owner = await signedInOwner();
  const signedIn = (await authorize(owner, { access: "write", vaults: "all" })).access_token;
  accountId = signedIn.split(":")[0] ?? panic("Not a token of the provider");
  token = (await grantDirectly(accountId, { access: "write", vaults: "all" }, APP, THIS_DEVICE))
    .access_token;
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
const device = (first: string, metadata: GrantMetadata = THIS_DEVICE) => {
  let current = first;
  let issuedAt = Date.now();
  return async (): Promise<string> => {
    if (Math.abs(Date.now() - issuedAt) > TOKEN_REFRESHED_AFTER_MS) {
      const consent = { access: "write", vaults: "all" } as const;
      current = (await grantDirectly(accountId, consent, APP, metadata)).access_token;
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
    const consent = { access: "write", vaults: "all" } as const;
    const tokens = await grantDirectly(accountId, consent, APP, ANOTHER_DEVICE);
    const vault = vaultOf.get(server) ?? panic("Not a vault this test opened");
    return client(vault, undefined, device(tokens.access_token, ANOTHER_DEVICE));
  },
  limits: env.TEST_SIZE_LIMITS ?? panic("vitest.config.ts sets TEST_SIZE_LIMITS"),
  deviceNames: { opened: "Kushi · macOS 上的 Chrome", another: "Kushi · Android 上的 Chrome" },
  integrationKey: async (server, name) => {
    const vault = vaultOf.get(server) ?? panic("Not a vault this test opened");
    const { key } = await createIntegrationKey(owner, {
      name,
      vaults: [vault],
      abilities: ["read", "write"],
    });
    return client(vault, undefined, async () => key);
  },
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
    const tokens = await authorize(
      owner,
      { access: "read", vaults: "all" },
      await registerMcpClient(),
    );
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

  test("the activity log of a vault the token was not given is forbidden (403)", async () => {
    const given = await createVault(token, crypto.randomUUID());
    const other = await createVault(token, crypto.randomUUID());
    const { access_token: one } = await authorize(owner, { access: "write", vaults: [given] });

    const read = await client(other, undefined, async () => one).activity();

    expect(read._tag === "Err" ? read.error : undefined).toEqual(new Forbidden());
  });

  test("an integration key cannot read the activity log (403)", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const { key } = await createIntegrationKey(owner, {
      name: "排程",
      vaults: [vault],
      abilities: ["read", "write"],
    });

    const read = await client(vault, undefined, async () => key).activity();

    expect(read._tag === "Err" ? read.error : undefined).toEqual(new Forbidden());
  });

  /** A report that `raw` did not sync, too large, now. */
  const tooLarge = (id: string, raw: string): Report => ({
    id,
    at: Date.now(),
    event: {
      type: "unsynced",
      path: notePath(raw),
      reason: { _tag: "TooLarge", size: 9, limit: 8 },
    },
  });

  test("reports to a vault the token was not given are forbidden (403)", async () => {
    const given = await createVault(token, crypto.randomUUID());
    const other = await createVault(token, crypto.randomUUID());
    const { access_token: one } = await authorize(owner, { access: "write", vaults: [given] });

    const sent = await client(other, undefined, async () => one).report([tooLarge("r1", "a.md")]);

    expect(sent._tag === "Err" ? sent.error : undefined).toEqual(new Forbidden());
    expect(must(await client(other).activity()).entries).toEqual([]);
  });

  test("a device that only reads reports all the same", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const { access_token: reader } = await authorize(owner, { access: "read", vaults: [vault] });

    must(await client(vault, undefined, async () => reader).report([tooLarge("r1", "a.md")]));

    const read = must(await client(vault).activity());
    expect(read.entries.map(({ event }) => event.type)).toEqual(["unsynced"]);
  });

  test("a report of a kind the server does not know is left out, and the others logged", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const unknown = { id: "r0", at: Date.now(), event: { type: "importFinished", path: "a" } };

    const response = await worker.default.fetch(`${ORIGIN}${apiPaths.reports(vault)}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        [API_VERSION_HEADER]: String(API_VERSION),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ reports: [unknown, tooLarge("r1", "a.md")] }),
    });

    expect(response.status).toBe(204);
    const read = must(await client(vault).activity());
    expect(read.entries.map(({ event }) => event.type)).toEqual(["unsynced"]);
  });

  test("changes logged before changes had a device and a time are not in the activity log, and are forgotten", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    // As the change log held them before the migration that added `actor` and `at`.
    await runInDurableObject(env.VAULT.get(env.VAULT.idFromName(vault)), (_object, state) => {
      for (const path of ["舊.md", "更舊.md"]) {
        state.storage.sql.exec(
          "INSERT INTO changes (event) VALUES (?)",
          JSON.stringify({ type: "create", entry: { kind: "folder", path } }),
        );
      }
    });
    const server = client(vault);
    must(await server.create(notePath("新.md"), encodeUtf8("一")));

    const read = must(await server.activity());
    const fromBefore = await server.changesSince("0");

    expect(
      read.entries.map(({ event }) =>
        "path" in event ? event.path : "from" in event ? event.from : event.type,
      ),
    ).toEqual(["新.md"]);
    expect(fromBefore._tag === "Err" ? fromBefore.error : undefined).toEqual(
      new CursorExpired("0"),
    );
  });

  test("the cleanup that empties the trash forgets the changes and reports older than 90 days too", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const server = client(vault);
    const stub = env.VAULT.get(env.VAULT.idFromName(vault));
    // A change from before changes had a time, and a report from 91 days ago.
    await runInDurableObject(stub, (_object, state) => {
      state.storage.sql.exec(
        "INSERT INTO changes (event) VALUES (?)",
        JSON.stringify({ type: "create", entry: { kind: "folder", path: "舊" } }),
      );
      state.storage.sql.exec(
        "INSERT INTO reports (id, actor, at, event, problem) VALUES (?, ?, ?, ?, 0)",
        "r-old",
        "",
        Date.now() - 91 * 24 * 60 * 60 * 1000,
        JSON.stringify({ type: "resolved", path: "a.md", how: "synced" }),
      );
    });
    must(await server.create(notePath("新.md"), encodeUtf8("一")));

    must(await server.trash());

    const left = await runInDurableObject(stub, (_object, state) => ({
      untimed: state.storage.sql
        .exec<{ count: number }>("SELECT COUNT(*) AS count FROM changes WHERE at IS NULL")
        .one().count,
      reports: state.storage.sql
        .exec<{ count: number }>("SELECT COUNT(*) AS count FROM reports")
        .one().count,
    }));
    expect(left).toEqual({ untimed: 0, reports: 0 });
  });

  test("a conflict copy's create keeps the shape a client from before conflict copies reads, the new field beside it", async () => {
    const server = await open({ files: { "a.md": "一" } });
    const vault = vaultOf.get(server) ?? panic("Not a vault this test opened");
    const { cursor } = must(await server.list());
    must(
      await server.create(notePath("a 衝突副本.md"), bytes("二"), { conflictOf: notePath("a.md") }),
    );

    const response = await worker.default.fetch(`${ORIGIN}${apiPaths.changes(vault, cursor)}`, {
      headers: { Authorization: `Bearer ${token}`, [API_VERSION_HEADER]: String(API_VERSION) },
    });

    const { changes } = await response.json<{ changes: Record<string, unknown>[] }>();
    // What a client from before reads of a create: its type and its entry, nothing else.
    const { conflictOf, ...known } = changes[0] ?? {};
    const version = (await listedVersion(server, "a 衝突副本.md")) ?? panic("no conflict copy");
    // The entry has a later field too, its modification time, which that client ignores.
    expect(known).toMatchObject({
      type: "create",
      entry: { kind: "file", path: "a 衝突副本.md", version, hash: sha256Hex(bytes("二")) },
    });
    expect(Object.keys(known).toSorted()).toEqual(["entry", "type"]);
    expect(conflictOf).toBe("a.md");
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

/** The version the file list gives the file at `path`. */
const listedVersion = async (server: ServerVault, path: string) => {
  const entry = must(await server.list()).entries.find((each) => each.path === path);
  return entry?.kind === "file" ? entry.version : undefined;
};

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

const limits = env.TEST_SIZE_LIMITS ?? panic("vitest.config.ts sets TEST_SIZE_LIMITS");

/** Uploads `body` to `path` over plain HTTP, creating it, with `headers` besides. */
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

describe("uploads without a Kushi-Hash", () => {
  /** An attachment over the limit for uploads without a hash, but within an attachment's. */
  const unhashedTooLarge = () => crypto.getRandomValues(new Uint8Array(limits.unhashedUpload + 1));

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

  test("within their own limit are taken and read back the same", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const content = crypto.getRandomValues(new Uint8Array(limits.unhashedUpload));

    const response = await put(vault, "附件/a.pdf", content);

    expect(response.status).toBe(201);
    const read = must(await client(vault).read(notePath("附件/a.pdf")));
    expect(read.content).toEqual(content);
    expect(read.hash).toBe(sha256Hex(content));
  });

  test("a note without one is taken", async () => {
    const vault = await createVault(token, crypto.randomUUID());

    const response = await put(vault, "a.md", encodeUtf8("一則筆記"));

    expect(response.status).toBe(201);
    expect(must(await client(vault).read(notePath("a.md"))).content).toEqual(
      encodeUtf8("一則筆記"),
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

/**
 * A body of `size` bytes sent as a stream, so without a Content-Length;
 * `pulled()` says how much of it the server read.
 */
const streamed = (size: number) => {
  const chunk = 1024;
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull: (controller) => {
      if (sent >= size) {
        controller.close();
        return;
      }
      const next = Math.min(chunk, size - sent);
      sent += next;
      controller.enqueue(crypto.getRandomValues(new Uint8Array(next)));
    },
  });
  return { body, pulled: () => sent };
};

/** Uploads a stream to `path` over plain HTTP, creating it, with `headers` besides. */
const putStream = async (
  vault: string,
  path: string,
  body: ReadableStream<Uint8Array>,
  headers = {},
) =>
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

describe("uploads without a Content-Length", () => {
  test("without a Kushi-Hash, over their limit, are too large before the body is read to the end", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const upload = streamed(limits.unhashedUpload * 10);

    const response = await putStream(vault, "附件/a.pdf", upload.body);

    expect(response.status).toBe(413);
    expect((await response.json<ErrorBody>()).limit).toBe(limits.unhashedUpload);
    expect(upload.pulled()).toBeLessThan(limits.unhashedUpload * 2);
  });

  test("without a Kushi-Hash, within their limit, are taken", async () => {
    const vault = await createVault(token, crypto.randomUUID());

    const response = await putStream(vault, "附件/a.pdf", streamed(limits.unhashedUpload).body);

    expect(response.status).toBe(201);
  });

  test("of an attachment with a Kushi-Hash are a bad request, as R2 takes only a stream of known length", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const content = crypto.getRandomValues(new Uint8Array(1024));
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        controller.enqueue(content);
        controller.close();
      },
    });

    const response = await putStream(vault, "附件/a.png", body, {
      [HASH_HEADER]: sha256Hex(content),
    });

    expect(response.status).toBe(400);
    expect(await response.json<ErrorBody>()).toEqual(
      expect.objectContaining({ error: "invalid_request" }),
    );
  });
});

describe("the task store (任務庫)", () => {
  /** Tasks nobody else in this file stores, so R2 has them only if the server put them there. */
  const someTasks = (size = 0) =>
    encodeUtf8(`{"id":"${crypto.randomUUID()}","title":"${"訂".repeat(size)}"}`);
  const inR2 = async (content: Uint8Array) =>
    (await env.ATTACHMENTS.head(sha256Hex(content))) !== null;
  const store = notePath(taskStorePath);

  test.each([
    ["with a Kushi-Hash", (content: Uint8Array) => ({ [HASH_HEADER]: sha256Hex(content) })],
    ["without one", () => ({})],
  ])("creating it and writing it %s puts nothing in R2", async (_, hashed) => {
    const vault = await createVault(token, crypto.randomUUID());
    const [first, second] = [someTasks(), someTasks()];

    const created = await put(vault, taskStorePath, first, hashed(first));
    expect(created.status).toBe(201);
    const { version } = must(await client(vault).read(store));
    const written = await worker.default.fetch(`${ORIGIN}${apiPaths.file(vault, taskStorePath)}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        [API_VERSION_HEADER]: String(API_VERSION),
        "If-Match": version,
        ...hashed(second),
      },
      body: second,
    });
    expect(written.status).toBe(200);

    expect(must(await client(vault).read(store)).content).toEqual(second);
    expect([await inR2(first), await inR2(second)]).toEqual([false, false]);
  });

  test("with content that is not its Kushi-Hash it is refused, small or large", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    for (const content of [someTasks(), someTasks(limits.note / 3)]) {
      const response = await put(vault, taskStorePath, content, {
        [HASH_HEADER]: sha256Hex(encodeUtf8("別的")),
      });
      expect(await response.json<ErrorBody>()).toEqual({ error: "hash_mismatch" });
    }
    expect(must(await client(vault).list()).entries).toEqual([]);
  });

  test("over a note's limit it goes to R2, with a Kushi-Hash or without", async () => {
    for (const hashed of [true, false]) {
      const vault = await createVault(token, crypto.randomUUID());
      const content = someTasks(limits.note / 3);
      const headers = hashed ? { [HASH_HEADER]: sha256Hex(content) } : {};

      expect((await put(vault, taskStorePath, content, headers)).status).toBe(201);

      expect(must(await client(vault).read(store)).content).toEqual(content);
      expect(await inR2(content)).toBe(true);
    }
  });

  test("writing it forgets its versions from 30 days ago, though nobody looks at its history", async () => {
    const vault = env.VAULT.get(env.VAULT.idFromName(crypto.randomUUID()));
    // Read past the interface: asking for the history forgets old versions by itself.
    const kept = async () =>
      runInDurableObject(vault, (_vault, { storage: { sql } }) =>
        sql
          .exec<{ text: string }>("SELECT text FROM history ORDER BY seq")
          .toArray()
          .map((row) => row.text),
      );
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    try {
      let { version } = must(await vault.create(store, encodeUtf8("第 0 天")));
      for (const days of [20, 40]) {
        vi.setSystemTime(Date.now() + 20 * 24 * 60 * 60 * 1000);
        ({ version } = must(await vault.write(store, encodeUtf8(`第 ${days} 天`), version)));
      }
      expect(await kept()).toEqual(["第 20 天", "第 40 天"]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("one kept in R2 from before reads the same, and leaves R2 with the next write", async () => {
    const server = await open({ files: { ".kushi/ignore": "" } });
    const [old, next] = [someTasks(), someTasks()];
    const hash = sha256Hex(old);
    await env.ATTACHMENTS.put(hash, old);
    const vault = env.VAULT.get(env.VAULT.idFromName(vaultOf.get(server) ?? panic("no vault")));
    must(await vault.createAttachment(store, hash));

    const read = must(await server.read(store));
    expect(read.content).toEqual(old);
    must(await server.write(store, next, read.version));

    expect(must(await server.read(store)).content).toEqual(next);
    expect(await inR2(next)).toBe(false);
  });
});

describe("uploads with a Kushi-Hash", () => {
  test("whose content is not that hash are refused (400, hash_mismatch), and nothing is stored", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const content = crypto.getRandomValues(new Uint8Array(1024));
    const other = sha256Hex(crypto.getRandomValues(new Uint8Array(1024)));

    const response = await put(vault, "附件/a.png", content, { [HASH_HEADER]: other });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "hash_mismatch" });
    expect(await env.ATTACHMENTS.head(other)).toBeNull();
    expect((await client(vault).read(notePath("附件/a.png")))._tag).toBe("Err");
  });

  test("naming content R2 already has are still checked, so a hash alone gets nobody that content", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const secret = crypto.getRandomValues(new Uint8Array(1024));
    must(await (await open({ files: {} })).create(notePath("別人的.png"), secret));

    const response = await put(vault, "偷看.png", new Uint8Array(1024), {
      [HASH_HEADER]: sha256Hex(secret),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "hash_mismatch" });
  });

  test("of a note whose content is not that hash are refused too", async () => {
    const vault = await createVault(token, crypto.randomUUID());

    const response = await put(vault, "a.md", encodeUtf8("一"), {
      [HASH_HEADER]: sha256Hex(encodeUtf8("二")),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "hash_mismatch" });
  });

  test("that is not a SHA-256 in hex is a bad request", async () => {
    const vault = await createVault(token, crypto.randomUUID());

    const response = await put(vault, "附件/a.png", new Uint8Array(8), { [HASH_HEADER]: "abc" });

    expect(response.status).toBe(400);
    expect(await response.json<ErrorBody>()).toEqual(
      expect.objectContaining({ error: "invalid_request" }),
    );
  });
});

describe("large attachments", () => {
  /** Every deployment's limits, not the tests' small ones: the Worker as deployed. */
  const deployed = { ...env, TEST_SIZE_LIMITS: SIZE_LIMITS };
  const deployedFetch = async (url: string, { cf: _cf, ...init }: RequestInit) => {
    // Over HTTP a body of bytes comes with its Content-Length; a Request made here has none.
    const headers = new Headers(init.headers);
    if (init.body instanceof Uint8Array) {
      headers.set("Content-Length", String(init.body.byteLength));
    }
    return handler.fetch(
      new Request(url, { ...init, headers }),
      deployed,
      createExecutionContext(),
    );
  };

  test("a 40 MB attachment, more than one Durable Object RPC carries, uploads and reads back the same", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const server = createHttpServerVault({
      server: ORIGIN,
      vault,
      accessToken: async () => token,
      fetch: deployedFetch,
      hash: webCryptoSha256,
    });
    const content = new Uint8Array(40_000_000);
    for (let at = 0; at < content.length; at += 65_536) {
      crypto.getRandomValues(content.subarray(at, at + 65_536));
    }

    const created = must(await server.create(notePath("附件/大.pdf"), content));
    const read = must(await server.read(notePath("附件/大.pdf")));

    expect(read.hash).toBe(created.hash);
    expect(read.content.byteLength).toBe(content.byteLength);
    // Compared by hash: toEqual takes seconds over 40 MB.
    expect(await webCryptoSha256(read.content)).toBe(await webCryptoSha256(content));
  }, 60_000);
});

describe("from an app on another origin", () => {
  /** The response headers a browser shows a cross-origin caller without being told to. */
  const SAFELISTED = [
    "cache-control",
    "content-language",
    "content-length",
    "content-type",
    "expires",
    "last-modified",
    "pragma",
  ];

  /** The names a response exposes to cross-origin callers, in lower case. */
  const exposedBy = (response: Response): string[] =>
    (response.headers.get("Access-Control-Expose-Headers") ?? "")
      .split(",")
      .map((name) => name.trim().toLowerCase());

  /** `response` as a browser shows it cross-origin: without the headers it does not expose. */
  const seenCrossOrigin = (response: Response): Response => {
    const visible = new Set([...SAFELISTED, ...exposedBy(response)]);
    const headers = [...response.headers].filter(([name]) => visible.has(name.toLowerCase()));
    return new Response(response.body, { status: response.status, headers });
  };

  /** A client in a page of another origin, and the last response as the server sent it. */
  const crossOriginClient = (vault: string) => {
    let last: Response | undefined;
    const server = createHttpServerVault({
      server: ORIGIN,
      vault,
      accessToken: async () => token,
      fetch: async (url, init) => {
        const headers = { ...init.headers, Origin: "https://somewhere.else" };
        last = await worker.default.fetch(url, { ...init, headers });
        return seenCrossOrigin(last);
      },
    });
    return { server, last: () => last ?? panic("Nothing was asked yet.") };
  };

  test.each([
    ["a note", "a.md", encodeUtf8("一")],
    ["an attachment", "附件/a.png", BLUE_PNG],
  ])("%s reads back with its version and hash", async (_, name, content) => {
    const vault = await createVault(token, crypto.randomUUID());
    const path = notePath(name);
    const { version, hash } = must(await client(vault).create(path, content));

    const read = await crossOriginClient(vault).server.read(path);

    expect(read).toEqual({ _tag: "Ok", value: { content, version, hash } });
  });

  test("a thumbnail (縮圖) comes with its image's hash", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const path = notePath("附件/a.png");
    const { hash } = must(await client(vault).create(path, BLUE_PNG));

    const read = must(await crossOriginClient(vault).server.thumbnail(path));

    expect(read.hash).toBe(hash);
  });

  test("an old version comes with its hash", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const path = notePath("a.md");
    const content = encodeUtf8("一");
    const { hash } = must(await client(vault).create(path, content));
    const [first] = must(await client(vault).history(path));
    const id = first?.id ?? panic("The note has no version");

    const read = await crossOriginClient(vault).server.readVersion(path, id);

    expect(read).toEqual({ _tag: "Ok", value: { content, hash } });
  });

  test("the headers the OAuth provider exposes stay exposed", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const { server, last } = crossOriginClient(vault);

    must(await server.list());

    expect(exposedBy(last())).toEqual(expect.arrayContaining(["www-authenticate", "retry-after"]));
  });
});

describe("thumbnails (縮圖)", () => {
  const path = notePath("附件/a.png");

  /** An error as the Images binding throws it. */
  const imagesError = (code: number, message: string) =>
    Object.assign(new Error(message), { code });

  /**
   * A client of the Worker with `images` in place of Cloudflare Images, and a
   * vault of its own holding `content` at `path`.
   */
  const withImages = async (images: ImagesBinding, content: Uint8Array<ArrayBuffer>) => {
    const vault = await createVault(token, crypto.randomUUID());
    // Past the API, whose limits here are too small for a large image.
    const stub = env.VAULT.get(env.VAULT.idFromName(vault));
    const { hash } = await runInDurableObject(stub, async (object) =>
      must(await object.create(path, content)),
    );
    const server = createHttpServerVault({
      server: ORIGIN,
      vault,
      accessToken: async () => token,
      fetch: async (url, { cf: _cf, ...init }: RequestInit) =>
        handler.fetch(new Request(url, init), { ...env, IMAGES: images }, createExecutionContext()),
    });
    return { server, hash, vault };
  };

  /**
   * Images failing with each of `errors` in turn, then working as the local
   * simulator does; `asked` says what each transformation was asked to be.
   */
  const imagesFailing = (...errors: readonly Error[]) => {
    const asked: { transform: ImageTransform; output: ImageOutputOptions }[] = [];
    const left = [...errors];
    const unused = () => panic("The Worker does not use this of Images.");
    const images: ImagesBinding = {
      info: unused,
      text: unused,
      hosted: env.IMAGES.hosted,
      input: (stream) => ({
        draw: unused,
        output: unused,
        transform: (transform) => ({
          draw: unused,
          transform: unused,
          output: async (output) => {
            asked.push({ transform, output });
            const error = left.shift();
            if (error !== undefined) return Promise.reject(error);
            return env.IMAGES.input(stream).transform(transform).output(output);
          },
        }),
      }),
    };
    return { images, asked };
  };

  /** A PNG no other test has, so R2 holds no thumbnail of it: bytes after its end are ignored. */
  const freshPng = (png = RED_PNG) =>
    Uint8Array.from([...png, ...crypto.getRandomValues(new Uint8Array(16))]);

  test("are made once: the second read, of any file with that content, comes from R2", async () => {
    const { images, asked } = imagesFailing();
    const content = freshPng();
    const { server, vault } = await withImages(images, content);

    const first = must(await server.thumbnail(path));
    must(await client(vault).create(notePath("同一張.png"), content));
    const second = must(await server.thumbnail(notePath("同一張.png")));

    expect(second).toEqual(first);
    expect(asked).toEqual([
      {
        transform: { width: 160, height: 160, fit: "cover" },
        output: { format: "image/webp", anim: false },
      },
    ]);
  });

  test.each([
    ["the quota is used up (9422)", imagesError(9422, "IMAGES_TRANSFORM_ERROR 9422: limit")],
    ["Images times out (9529)", imagesError(9529, "IMAGES_TRANSFORM_ERROR 9529: timeout")],
    // How the binding tells an error response that names no code.
    ["Images is down", imagesError(9523, "Unexpected error response 500: oops")],
    ["the binding fails without a code", new Error("Network connection lost.")],
  ])("when %s, fail for now, and the next read makes it", async (_, error) => {
    const { server, hash } = await withImages(imagesFailing(error).images, freshPng());

    const first = await server.thumbnail(path);
    const second = must(await server.thumbnail(path));

    expect(first).toEqual({ _tag: "Err", error: new ServerFailed(503) });
    expect(second.hash).toBe(hash);
  });

  test.each([
    ["not an image (9412)", imagesError(9412, "IMAGES_TRANSFORM_ERROR 9412: not an image")],
    ["over 100 megapixels (9413)", imagesError(9413, "IMAGES_TRANSFORM_ERROR 9413: too large")],
    ["of a format it does not take (9520)", imagesError(9520, "IMAGES_TRANSFORM_ERROR 9520: no")],
    ["broken (9523)", imagesError(9523, "IMAGES_TRANSFORM_ERROR 9523: could not decode")],
  ])("an image Images finds %s has none", async (_, error) => {
    const { server, hash } = await withImages(imagesFailing(error).images, freshPng());

    expect(await server.thumbnail(path)).toEqual({
      _tag: "Err",
      error: new NoThumbnail(path, hash),
    });
  });

  test("an image over 20 MB has none, and Images is not asked", async () => {
    const { images, asked } = imagesFailing();
    const content = new Uint8Array(20_000_001);
    content.set(RED_PNG);
    const { server, hash } = await withImages(images, content);

    expect(await server.thumbnail(path)).toEqual({
      _tag: "Err",
      error: new NoThumbnail(path, hash),
    });
    expect(asked).toEqual([]);
  });

  test("a vault the token was not given is forbidden (403)", async () => {
    const given = await createVault(token, crypto.randomUUID());
    const other = await createVault(token, crypto.randomUUID());
    must(await client(other).create(path, BLUE_PNG));
    const { access_token: one } = await authorize(owner, { access: "write", vaults: [given] });

    const read = await client(other, undefined, async () => one).thumbnail(path);

    expect(read).toEqual({ _tag: "Err", error: new Forbidden() });
  });

  test("outside the folder a credential reaches, one is forbidden (403), and inside it is not", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const outside = notePath("別的/a.png");
    must(await client(vault).create(path, BLUE_PNG));
    must(await client(vault).create(outside, BLUE_PNG));
    // No way to sign in gives a grant a folder yet, and an integration key, which has one, is refused before.
    const credential: Credential = {
      _tag: "Grant",
      accountId,
      grantId: "a grant",
      reach: { _tag: "Folder", vault, path: notePath("附件") },
      scope: ["read"],
      auth: { token, audience: ORIGIN, scope: ["read"] },
    };
    const asks = createHttpServerVault({
      server: ORIGIN,
      vault,
      accessToken: async () => token,
      fetch: (url, { cf: _cf, ...init }: RequestInit) =>
        answerApi(new Request(url, init), env, credential),
    });

    expect(await asks.thumbnail(outside)).toEqual({ _tag: "Err", error: new Forbidden() });
    expect((await asks.thumbnail(path))._tag).toBe("Ok");
  });

  test("a device that only reads gets them", async () => {
    const vault = await createVault(token, crypto.randomUUID());
    const { hash } = must(await client(vault).create(path, BLUE_PNG));
    const { access_token: reader } = await authorize(owner, { access: "read", vaults: [vault] });

    const read = must(await client(vault, undefined, async () => reader).thumbnail(path));

    expect(read.hash).toBe(hash);
  });
});
