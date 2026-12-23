import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env, exports as worker } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { notePath } from "@kushi/core/core/vault/vault-contract.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import {
  diagnosticsPaths,
  type EntryKind,
  MCP_TOOLS,
  OPERATION_HEADER,
  parsePathKeyBody,
  pathToken,
  REQUEST_HEADER,
} from "@kushi/core/sync/diagnostics/index.ts";
import { apiPaths } from "@kushi/core/sync/http-server-vault.ts";
import { call, createIntegrationKey } from "../access/testing.ts";
import handler from "../index.ts";
import { mcpClient, registerMcpClient } from "../mcp/testing.ts";
import { authorize, type Browser, createVault, ORIGIN, signedInOwner } from "../oauth/testing.ts";
import { captureLog } from "./testing.ts";

let owner: Browser;
let token = "";
let vault = "";

beforeAll(async () => {
  owner = await signedInOwner();
  token = (await authorize(owner, { access: "write", vaults: "all" })).access_token;
  vault = await createVault(token, "筆記");
});

afterEach(() => {
  vi.restoreAllMocks();
});

const create = (path: string, content = "內容", headers: Record<string, string> = {}) =>
  call(token, "PUT", apiPaths.file(vault, path), content, { "If-None-Match": "*", ...headers });

/** The token of `path` in the vault, as a device that reads the vault makes it. */
const tokenOf = async (kind: EntryKind, path: string) => {
  const response = await call(token, "GET", diagnosticsPaths.pathKey(vault));
  const key = parsePathKeyBody(await response.json()) ?? panic("no key in the answer");
  return pathToken(key, kind, notePath(path));
};

describe("the vault's key for path tokens (路徑代號)", () => {
  test("is the same each time, for a device that may only read too", async () => {
    const reader = await authorize(owner, { access: "read", vaults: [vault] });
    const read = async (bearer: string) => {
      const response = await call(bearer, "GET", diagnosticsPaths.pathKey(vault));
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      return parsePathKeyBody(await response.json());
    };

    const key = await read(token);

    expect(key).toBeDefined();
    expect(await read(reader.access_token)).toBe(key);
    expect(await read(token)).toBe(key);
  });

  test("is refused to an integration key, and to a device without the vault", async () => {
    const other = await createVault(token, "別的");
    const elsewhere = await authorize(owner, { access: "write", vaults: [other] });
    const { key } = await createIntegrationKey(owner, {
      name: "腳本",
      vaults: "all",
      abilities: ["read", "write"],
    });

    for (const bearer of [key, elsewhere.access_token]) {
      const response = await call(bearer, "GET", diagnosticsPaths.pathKey(vault));
      expect(response.status).toBe(403);
      expect(await response.text()).not.toMatch(/[0-9a-f]{64}/);
    }
  });
});

describe("a request to the API", () => {
  test("is one event: what it did, to which file, how it ended, and the client's IDs", async () => {
    const path = "旅行/京都.md";
    const expected = await tokenOf("file", path);
    const log = captureLog();

    const response = await create(path, "第一天", {
      [OPERATION_HEADER]: "operation-1",
      [REQUEST_HEADER]: "request-1",
      "Content-Length": "9",
    });

    expect(response.status).toBe(201);
    const events = await log.settled(1);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      _tag: "ServerRequest",
      source: "server",
      environment: "production",
      vault,
      route: "files",
      method: "PUT",
      status: 201,
      path: { token: expected, extension: "md" },
      operation: "operation-1",
      request: "request-1",
    });
    expect(events[0]?.durationMs).toBeGreaterThanOrEqual(0);
    expect(Object.keys(events[0]?.steps ?? {})).toEqual(["authorize", "answer"]);
    // One line, so Workers Logs keeps it as one entry.
    expect(log.lines).toHaveLength(1);
    expect(log.lines[0]).not.toContain("\n");
  });

  test("without the client's IDs has none of the request's, and an operation of its own", async () => {
    const log = captureLog();
    await call(token, "GET", apiPaths.list(vault));
    await call(token, "GET", apiPaths.list(vault), undefined, {
      [OPERATION_HEADER]: "不是 ID",
      [REQUEST_HEADER]: "旅行/京都.md",
    });

    const [first, second] = await log.settled(2);
    expect(first).not.toHaveProperty("request");
    expect(second).not.toHaveProperty("request");
    expect(first?.operation).toBeDefined();
    expect(first?.operation).not.toBe(second?.operation);
  });

  test("a move has the tokens of both places, told as a file or a folder", async () => {
    await create("舊目錄/一.md");
    const [folder, moved, file, renamed] = await Promise.all([
      tokenOf("folder", "舊目錄"),
      tokenOf("folder", "新目錄"),
      tokenOf("file", "新目錄/一.md"),
      tokenOf("file", "新目錄/二.md"),
    ]);
    const move = (from: string, to: string) =>
      call(token, "POST", apiPaths.move(vault), JSON.stringify({ from, to, links: "rewrite" }));
    const log = captureLog();

    expect(await (await move("舊目錄", "新目錄")).json()).toEqual({ rewritten: [] });
    await move("新目錄/一.md", "新目錄/二.md");
    expect((await move("沒有.md", "也沒有.md")).status).toBe(404);

    expect(await log.settled(3)).toMatchObject([
      { route: "move", status: 200, path: { token: folder }, to: { token: moved } },
      { route: "move", status: 200, path: { token: file }, to: { token: renamed } },
      { route: "move", status: 404, path: { extension: "md" }, to: { extension: "md" } },
    ]);
  });

  test("a folder's token is a folder's", async () => {
    const expected = await tokenOf("folder", "空的");
    const log = captureLog();

    await call(token, "PUT", apiPaths.folder(vault, "空的"), undefined, { "If-None-Match": "*" });

    expect(await log.settled(1)).toMatchObject([{ route: "folders", path: { token: expected } }]);
  });

  test("one refused says so, without a vault or a path it may not reach", async () => {
    const { key } = await createIntegrationKey(owner, {
      name: "只讀",
      vaults: [vault],
      abilities: ["read"],
    });
    const log = captureLog();

    await call("no-such-token", "GET", apiPaths.file(vault, "京都.md"));
    await call(key, "GET", apiPaths.activity(vault));
    await call(token, "GET", apiPaths.file("no-such-vault", "京都.md"));
    await call(token, "GET", "/api/vaults/no-such-vault/mcp");

    const events = await log.settled(4);
    expect(events).toMatchObject([
      { route: "files", status: 401 },
      { route: "activity", status: 403 },
      { route: "files", status: 403 },
      { route: "unknown", status: 404 },
    ]);
    for (const event of events) {
      expect(event).not.toHaveProperty("vault");
      expect(event).not.toHaveProperty("path");
    }
  });

  test("one the server fails on has the status 500, and still fails", async () => {
    const log = captureLog();
    const ctx = createExecutionContext();
    const ACCOUNTS: typeof env.ACCOUNTS = new Proxy(env.ACCOUNTS, {
      get: () => () => panic("the accounts are gone"),
    });

    await expect(
      handler.fetch(
        new Request(`${ORIGIN}/auth/login/options`, {
          method: "POST",
          headers: { Origin: ORIGIN },
        }),
        { ...env, ACCOUNTS },
        ctx,
      ),
    ).rejects.toThrow("the accounts are gone");
    await waitOnExecutionContext(ctx);

    expect(log.events()).toMatchObject([{ route: "sign-in", status: 500 }]);
  });

  test("says which commit and environment answered, when the deploy did", async () => {
    const log = captureLog();
    const ask = async (deployed: { KUSHI_ENVIRONMENT?: string; KUSHI_COMMIT?: string }) => {
      const { KUSHI_ENVIRONMENT: _environment, ...rest } = env;
      const ctx = createExecutionContext();
      await handler.fetch(
        new Request(`${ORIGIN}/.well-known/kushi`),
        { ...rest, ...deployed },
        ctx,
      );
      await waitOnExecutionContext(ctx);
    };

    await ask({ KUSHI_ENVIRONMENT: "preview", KUSHI_COMMIT: "46e3d02" });
    await ask({});

    const [preview, plain] = log.events();
    expect(preview).toMatchObject({
      route: "metadata",
      environment: "preview",
      commit: "46e3d02",
    });
    expect(plain).toMatchObject({ environment: "production" });
    expect(plain).not.toHaveProperty("commit");
  });
});

describe("signing in and granting access", () => {
  test("have only their kind, status and duration", async () => {
    const log = captureLog();
    await owner.get("/login?next=%2Faccount");
    await owner.get("/auth/account");
    await owner.get("/authorize?client_id=someone");
    await worker.default.fetch(`${ORIGIN}/oauth/token`, {
      method: "POST",
      headers: { [OPERATION_HEADER]: "op", "Content-Type": "application/x-www-form-urlencoded" },
      body: "grant_type=refresh_token&refresh_token=a:secret:token",
    });

    const events = await log.settled(4);
    expect(events.map((event) => event.route)).toEqual([
      "sign-in",
      "account",
      "authorize",
      "token",
    ]);
    const envelope = ["_tag", "id", "at", "source", "environment", "operation"];
    for (const event of events) {
      expect(Object.keys(event).toSorted()).toEqual(
        [...envelope, "route", "status", "durationMs"].toSorted(),
      );
    }
    expect(log.lines.join("\n")).not.toMatch(/secret|someone|next/);
  });
});

describe("a call of an MCP tool", () => {
  test("has the tool, how it ended and how long it took, and nothing it was given", async () => {
    const granted = await authorize(
      owner,
      { access: "write", vaults: [vault] },
      await registerMcpClient(),
    );
    const client = await mcpClient(granted.access_token);
    const log = captureLog();

    await client.callTool({ name: "list_notes", arguments: { vault } });
    await client.callTool({ name: "read_note", arguments: { vault, path: "沒有這篇.md" } });

    const calls = (await log.settled(2)).filter((event) => event.tool !== undefined);
    expect(calls).toMatchObject([
      { route: "mcp", tool: "list_notes", outcome: "ok" },
      { route: "mcp", tool: "read_note", outcome: "refused" },
    ]);
    for (const event of calls) {
      expect(event).not.toHaveProperty("path");
      expect(event).not.toHaveProperty("vault");
    }
  });

  test("counts the time until the tool is done, though the answer has begun", async () => {
    const granted = await authorize(
      owner,
      { access: "write", vaults: [vault] },
      await registerMcpClient(),
    );
    const slowVault: typeof env.VAULT = new Proxy(env.VAULT, {
      get: (vaults, name) =>
        name === "get"
          ? () => ({
              list: async () => {
                await scheduler.wait(60);
                return panic("the vault is gone");
              },
            })
          : vaults.idFromName.bind(vaults),
    });
    const log = captureLog();
    const ctx = createExecutionContext();

    const response = await handler.fetch(
      new Request(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${granted.access_token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "list_notes", arguments: { vault } },
        }),
      }),
      { ...env, VAULT: slowVault },
      ctx,
    );
    await response.text();
    await waitOnExecutionContext(ctx);

    const [event] = log.events();
    expect(event).toMatchObject({ route: "mcp", tool: "list_notes", outcome: "failed" });
    expect(event?.durationMs).toBeGreaterThanOrEqual(50);
  });

  test("every tool the server has can be told in the log", async () => {
    const granted = await authorize(
      owner,
      { access: "write", vaults: [vault] },
      await registerMcpClient(),
    );
    const client = await mcpClient(granted.access_token);

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).toSorted()).toEqual([...MCP_TOOLS].toSorted());
  });
});

describe("privacy", () => {
  // Made-up words that turn up nowhere else.
  const FOLDER = "獨特目錄zqfolder";
  const NAME = "獨特筆記zqname";
  const CONTENT = "獨特內容zqcontent";
  const QUERY = "獨特搜尋zqquery";
  const VAULT = "獨特筆記庫zqvault";
  const path = `${FOLDER}/${NAME}.md`;
  const moved = `${FOLDER}/${NAME}二.md`;
  const picture = `${FOLDER}/${NAME}.png`;

  /** No line holds any of the words, plain or as a URL has them. */
  const expectNothingOf = (lines: readonly string[], secrets: readonly string[] = []) => {
    const all = lines.join("\n");
    for (const word of [
      "zqfolder",
      "zqname",
      "zqcontent",
      "zqquery",
      "zqvault",
      "獨特",
      encodeURIComponent("獨特"),
      ORIGIN,
      "kushi.test",
      ...secrets,
    ]) {
      expect(all).not.toContain(word);
    }
  };

  test("nothing of names, content, searches or tokens is in the log of the API", async () => {
    const { key } = await createIntegrationKey(owner, {
      name: "寫入",
      vaults: "all",
      abilities: ["read", "write"],
    });
    const log = captureLog();
    const id = await createVault(token, VAULT);
    const send = (
      method: string,
      url: string,
      body?: string,
      headers: Record<string, string> = {},
      bearer = token,
    ) => call(bearer, method, url, body, headers);
    const json = JSON.stringify;
    const versionOf = async (response: Response) =>
      (await response.json<{ version: string }>()).version;
    const fresh = { "If-None-Match": "*" };

    await send("PUT", apiPaths.folder(id, `${FOLDER}/空`), undefined, fresh);
    const first = await versionOf(await send("PUT", apiPaths.file(id, path), CONTENT, fresh));
    await send("PUT", apiPaths.file(id, path, picture), CONTENT, fresh);
    await send("PUT", apiPaths.file(id, path), CONTENT, { "If-Match": "old" });
    await send("PUT", apiPaths.file(id, path), `${CONTENT}二`, { "If-Match": first });
    await send("PUT", apiPaths.file(id, picture), CONTENT.repeat(20), fresh);
    await send("GET", apiPaths.file(id, path));
    await send("GET", apiPaths.file(id, picture));
    await send("GET", apiPaths.thumbnail(id, picture));
    await send("POST", apiPaths.append(id, path), json({ heading: `# ${NAME}`, text: CONTENT }));
    await send("GET", apiPaths.search(id, QUERY));
    await send("GET", apiPaths.search(id, CONTENT));
    await send("GET", apiPaths.list(id));
    await send("GET", apiPaths.changes(id, QUERY));
    await (await send("POST", apiPaths.notes(id), json({ paths: [path] }))).text();
    await send(
      "POST",
      apiPaths.reports(id),
      json({ reports: [{ id: "r1", at: Date.now(), event: { type: NAME, path } }] }),
    );
    await send("GET", apiPaths.activity(id));
    await send("GET", apiPaths.history(id, path));
    await send("GET", apiPaths.version(id, path, "1"));
    await send("POST", apiPaths.move(id), json({ from: path, to: moved, links: "rewrite" }));
    await send("POST", apiPaths.move(id), json({ from: FOLDER, to: `${FOLDER}二`, links: "keep" }));
    await send("GET", apiPaths.file(id, `${FOLDER}二/${NAME}二.md`), undefined, {}, key);
    const read = await send("GET", apiPaths.file(id, `${FOLDER}二/${NAME}二.md`));
    await send("DELETE", apiPaths.file(id, `${FOLDER}二/${NAME}二.md`), undefined, {
      "If-Match": read.headers.get("Kushi-Version") ?? "",
    });
    await send("GET", apiPaths.trash(id));
    await send("GET", `/api/vaults/${id}/${encodeURIComponent(NAME)}?path=${QUERY}`);
    await send("GET", diagnosticsPaths.pathKey(id));
    await owner.get(`/account?name=${NAME}&path=${encodeURIComponent(path)}`);
    await worker.default.fetch(`${ORIGIN}/live/vaults/${id}?ticket=zqcontent&cursor=0`, {
      headers: { Upgrade: "websocket" },
    });

    const events = await log.settled(29);
    expect(events.filter((event) => event.path !== undefined).length).toBeGreaterThan(12);
    expectNothingOf(log.lines, [token, key]);
    const answered = await send("GET", diagnosticsPaths.pathKey(id));
    const pathKey = parsePathKeyBody(await answered.json()) ?? panic("no key in the answer");
    expect(log.lines.join("\n")).not.toContain(pathKey);
  });

  test("nor in the log of MCP", async () => {
    const id = await createVault(token, `${VAULT}二`);
    const granted = await authorize(
      owner,
      { access: "write", vaults: "all" },
      await registerMcpClient(),
    );
    const client = await mcpClient(granted.access_token);
    const log = captureLog();
    const tool = (name: string, given: Record<string, unknown>) =>
      client.callTool({ name, arguments: { vault: id, ...given } });

    await tool("list_vaults", {});
    await tool("create_note", { path, content: CONTENT });
    await tool("write_note", { path, content: CONTENT, version: QUERY });
    await tool("append_note", { path, heading: `# ${NAME}`, text: CONTENT });
    await tool("list_notes", { prefix: FOLDER });
    await tool("read_note", { path });
    await tool("read_note", { path: moved });
    await tool("read_note", { path: `../${NAME}` });
    await tool("read_file", { path });
    await tool("search", { query: QUERY });
    await tool("search", { query: CONTENT });
    await tool("move", { from: path, to: moved });
    await tool("note_history", { path: moved });
    await tool("read_note_version", { path: moved, id: QUERY });
    await tool("restore_note_version", { path: moved, id: "1", version: QUERY });
    await tool("delete_note", { path: moved, version: QUERY });
    await tool("list_trash", {});
    await tool("restore_from_trash", { id: QUERY });
    // Arguments that do not fit, and a tool there is not.
    await tool("read_note", { path: [NAME] }).catch(() => undefined);
    await tool(NAME, { path }).catch(() => undefined);

    const events = await log.settled(20);
    expect(events.filter((event) => event.tool !== undefined).length).toBeGreaterThanOrEqual(18);
    expectNothingOf(log.lines, [granted.access_token]);
  });
});
