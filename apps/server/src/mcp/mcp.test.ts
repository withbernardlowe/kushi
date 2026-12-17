// MCP over the Worker's /mcp, with the MCP SDK's client: an agent that
// registered itself signs in, then lists, reads and changes notes within
// what the owner granted it.
import { exports as worker } from "cloudflare:workers";
import type { CallToolResult, Client } from "@modelcontextprotocol/client";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { API_VERSION } from "@kushi/core/sync/protocol.ts";
import {
  authorize,
  type Browser,
  createVault,
  ORIGIN,
  routeFetchToWorker,
  signedInOwner,
} from "../oauth/testing.ts";
import {
  LISTING,
  mcpClient,
  NOTE,
  parsed,
  registerMcpClient,
  SEARCH,
  VAULTS,
  WRITTEN,
} from "./testing.ts";

let owner: Browser;
/** A token that may do anything, to set vaults up through the API. */
let ownerToken = "";

beforeAll(async () => {
  routeFetchToWorker();
  owner = await signedInOwner();
  ownerToken = (await authorize(owner, { access: "write", vaults: "all" })).access_token;
});

beforeEach(() => {
  routeFetchToWorker();
});

describe("vaults", () => {
  test("an agent that registered itself lists the vaults it was granted, and only those", async () => {
    const work = await createVault(ownerToken, `work-${crypto.randomUUID()}`);
    await createVault(ownerToken, `private-${crypto.randomUUID()}`);
    const agent = await registerMcpClient();
    const { access_token } = await authorize(owner, { access: "read", vaults: [work] }, agent);

    const mcp = await mcpClient(access_token);
    const result = await mcp.callTool({ name: "list_vaults", arguments: {} });

    expect(result.isError).toBeFalsy();
    expect(parsed(result, VAULTS).vaults.map((vault) => vault.id)).toEqual([work]);
  });
});

/** A vault holding `files`, put there through the API, and an agent's MCP client granted `access` to it. */
const agentWith = async (
  files: Record<string, string>,
  access: "read" | "write" = "write",
): Promise<{ vault: string; mcp: Client }> => {
  const vault = await createVault(ownerToken, crypto.randomUUID());
  for (const [path, content] of Object.entries(files)) {
    const created = await worker.default.fetch(
      `${ORIGIN}/api/vaults/${vault}/files?path=${encodeURIComponent(path)}`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${ownerToken}`,
          "Kushi-Api-Version": String(API_VERSION),
          "If-None-Match": "*",
        },
        body: content,
      },
    );
    expect(created.status).toBe(201);
  }
  const agent = await registerMcpClient();
  const { access_token } = await authorize(owner, { access, vaults: [vault] }, agent);
  return { vault, mcp: await mcpClient(access_token) };
};

describe("notes", () => {
  test("lists the paths in a vault, all of them or those under a prefix", async () => {
    const { vault, mcp } = await agentWith({
      "Inbox.md": "a",
      "projects/kushi.md": "b",
      "projects/old/notes.md": "c",
    });

    const all = await mcp.callTool({ name: "list_notes", arguments: { vault } });
    const projects = await mcp.callTool({
      name: "list_notes",
      arguments: { vault, prefix: "projects/" },
    });

    const paths = (result: CallToolResult) =>
      parsed(result, LISTING).entries.map((entry) => `${entry.kind} ${entry.path}`);
    expect(paths(all)).toEqual([
      "file Inbox.md",
      "folder projects",
      "file projects/kushi.md",
      "folder projects/old",
      "file projects/old/notes.md",
    ]);
    expect(paths(projects)).toEqual([
      "file projects/kushi.md",
      "folder projects/old",
      "file projects/old/notes.md",
    ]);
    expect(
      parsed(all, LISTING).entries.every(
        (entry) => entry.kind === "folder" || entry.version !== undefined,
      ),
    ).toBe(true);
  });

  test("reads a note with its version", async () => {
    const { vault, mcp } = await agentWith({ "日記/今天.md": "# 今天\n天氣很好" });
    const listed = await mcp.callTool({ name: "list_notes", arguments: { vault } });

    const read = await mcp.callTool({
      name: "read_note",
      arguments: { vault, path: "日記/今天.md" },
    });

    expect(read.structuredContent).toEqual({
      path: "日記/今天.md",
      content: "# 今天\n天氣很好",
      version: versionIn(listed, "日記/今天.md"),
    });
  });

  test("reading a note that is not there says so", async () => {
    const { vault, mcp } = await agentWith({});

    const read = await mcp.callTool({ name: "read_note", arguments: { vault, path: "nope.md" } });

    expect(read.isError).toBe(true);
    expect(read.structuredContent).toEqual({ error: "not_found" });
  });

  test("writes a note only at the version it was read at", async () => {
    const { vault, mcp } = await agentWith({ "todo.md": "- milk" });
    const read = parsed(
      await mcp.callTool({ name: "read_note", arguments: { vault, path: "todo.md" } }),
      NOTE,
    );

    const written = await mcp.callTool({
      name: "write_note",
      arguments: { vault, path: "todo.md", content: "- milk\n- eggs", version: read.version },
    });
    const stale = await mcp.callTool({
      name: "write_note",
      arguments: { vault, path: "todo.md", content: "- tea", version: read.version },
    });

    const now = parsed(
      await mcp.callTool({ name: "read_note", arguments: { vault, path: "todo.md" } }),
      NOTE,
    );
    expect(now.content).toBe("- milk\n- eggs");
    expect(parsed(written, WRITTEN).version).toBe(now.version);
    expect(stale.isError).toBe(true);
    expect(stale.structuredContent).toEqual({ error: "version_conflict", current: now.version });
  });

  test("creates a note, but not over one that exists", async () => {
    const { vault, mcp } = await agentWith({ "taken.md": "mine" });

    const created = await mcp.callTool({
      name: "create_note",
      arguments: { vault, path: "ideas/new.md", content: "# New" },
    });
    const clash = await mcp.callTool({
      name: "create_note",
      arguments: { vault, path: "taken.md", content: "yours" },
    });

    const read = parsed(
      await mcp.callTool({ name: "read_note", arguments: { vault, path: "ideas/new.md" } }),
      NOTE,
    );
    expect(read.content).toBe("# New");
    expect(parsed(created, WRITTEN).version).toBe(read.version);
    expect(clash.isError).toBe(true);
    expect(clash.structuredContent).toEqual({ error: "already_exists" });
    const taken = await mcp.callTool({ name: "read_note", arguments: { vault, path: "taken.md" } });
    expect(parsed(taken, NOTE).content).toBe("mine");
  });

  test("deletes a note only at the version it was read at", async () => {
    const { vault, mcp } = await agentWith({ "old.md": "bye" });
    const { version } = parsed(
      await mcp.callTool({ name: "read_note", arguments: { vault, path: "old.md" } }),
      NOTE,
    );

    const stale = await mcp.callTool({
      name: "delete_note",
      arguments: { vault, path: "old.md", version: "not-the-version" },
    });
    const deleted = await mcp.callTool({
      name: "delete_note",
      arguments: { vault, path: "old.md", version },
    });

    expect(stale.structuredContent).toEqual({ error: "version_conflict", current: version });
    expect(deleted.isError).toBeFalsy();
    const listed = await mcp.callTool({ name: "list_notes", arguments: { vault } });
    expect(parsed(listed, LISTING).entries).toEqual([]);
  });
});

describe("search", () => {
  test("an agent with read access finds notes by a substring, a two-character Chinese word too, with the lines", async () => {
    const { vault, mcp } = await agentWith(
      {
        "日記/今天.md": "# 今天\n天氣很好\n明天也是好天氣",
        "專案/kushi.md": "Kushi Server 的搜尋",
        "附件.txt": "天氣",
      },
      "read",
    );

    const chinese = await mcp.callTool({ name: "search", arguments: { vault, query: "天氣" } });
    const english = await mcp.callTool({
      name: "search",
      arguments: { vault, query: "kushi server" },
    });

    expect(chinese.isError).toBeFalsy();
    expect(parsed(chinese, SEARCH)).toEqual({
      hits: [
        {
          path: "日記/今天.md",
          count: 2,
          matches: [
            { line: 2, text: "天氣很好" },
            { line: 3, text: "明天也是好天氣" },
          ],
        },
      ],
    });
    expect(parsed(english, SEARCH).hits.map((hit) => hit.path)).toEqual(["專案/kushi.md"]);
  });

  test("a vault the grant does not list cannot be searched", async () => {
    const { mcp } = await agentWith({ "a.md": "天氣" }, "read");
    const other = await createVault(ownerToken, crypto.randomUUID());

    const answer = await mcp.callTool({
      name: "search",
      arguments: { vault: other, query: "天氣" },
    });

    expect(answer.isError).toBe(true);
    expect(answer.structuredContent).toEqual({ error: "not_found" });
  });
});

describe("what the grant allows", () => {
  test("with only read access, every tool that changes notes is refused and changes nothing", async () => {
    const { vault, mcp } = await agentWith({ "keep.md": "as is" }, "read");
    const { version } = parsed(
      await mcp.callTool({ name: "read_note", arguments: { vault, path: "keep.md" } }),
      NOTE,
    );

    const attempts = await Promise.all([
      mcp.callTool({
        name: "write_note",
        arguments: { vault, path: "keep.md", content: "changed", version },
      }),
      mcp.callTool({ name: "create_note", arguments: { vault, path: "new.md", content: "x" } }),
      mcp.callTool({ name: "delete_note", arguments: { vault, path: "keep.md", version } }),
    ]);

    for (const attempt of attempts) {
      expect(attempt.isError).toBe(true);
      expect(attempt.structuredContent).toEqual({ error: "forbidden" });
    }
    const listed = await mcp.callTool({ name: "list_notes", arguments: { vault } });
    expect(parsed(listed, LISTING).entries.map((entry) => entry.path)).toEqual(["keep.md"]);
    const kept = await mcp.callTool({ name: "read_note", arguments: { vault, path: "keep.md" } });
    expect(parsed(kept, NOTE)).toEqual({ path: "keep.md", content: "as is", version });
  });

  test("a vault the grant does not list cannot be seen, as if it did not exist", async () => {
    const { mcp } = await agentWith({});
    const other = await createVault(ownerToken, crypto.randomUUID());

    const answers = await Promise.all([
      mcp.callTool({ name: "list_notes", arguments: { vault: other } }),
      mcp.callTool({ name: "read_note", arguments: { vault: other, path: "a.md" } }),
      mcp.callTool({
        name: "create_note",
        arguments: { vault: other, path: "a.md", content: "x" },
      }),
      mcp.callTool({ name: "list_notes", arguments: { vault: crypto.randomUUID() } }),
    ]);

    for (const answer of answers) {
      expect(answer.isError).toBe(true);
      expect(answer.structuredContent).toEqual({ error: "not_found" });
    }
  });

  test("an agent in a web page on another origin is served, as the API serves the app", async () => {
    const { vault } = await agentWith({ "a.md": "x" });
    const agent = await registerMcpClient();
    const { access_token } = await authorize(owner, { access: "read", vaults: [vault] }, agent);

    const mcp = await mcpClient(access_token, "https://agent.example");
    const listed = await mcp.callTool({ name: "list_notes", arguments: { vault } });

    expect(parsed(listed, LISTING).entries.map((entry) => entry.path)).toEqual(["a.md"]);
  });

  test("a request without a valid token is turned away before any tool runs", async () => {
    const response = await worker.default.fetch(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain("resource_metadata=");
  });
});

/** The version `list_notes` gave for `path`. */
const versionIn = (listing: CallToolResult, path: string): string | undefined =>
  parsed(listing, LISTING).entries.find((entry) => entry.path === path)?.version;
