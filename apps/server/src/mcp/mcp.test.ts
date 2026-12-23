// MCP over the Worker's /mcp, with the MCP SDK's client: an agent that
// registered itself signs in, then lists, reads and changes notes within
// what the owner granted it.
import { exports as worker } from "cloudflare:workers";
import type { CallToolResult, Client } from "@modelcontextprotocol/client";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { z } from "zod";
import { API_VERSION } from "@kushi/core/sync/protocol.ts";
import { apiPaths } from "@kushi/core/sync/http-server-vault.ts";
import {
  api,
  authorize,
  type Browser,
  createVault,
  ORIGIN,
  routeFetchToWorker,
  signedInOwner,
} from "../oauth/testing.ts";
import {
  APPENDED,
  HISTORY,
  LISTING,
  mcpClient,
  MOVED,
  NOTE,
  parsed,
  registerMcpClient,
  SEARCH,
  TRASH,
  UNTRASHED,
  VAULTS,
  VERSION,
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
  files: Record<string, string | Uint8Array<ArrayBuffer>>,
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

  test("reading a file that is not a note points to read_file, even when it is UTF-8 text", async () => {
    const { vault, mcp } = await agentWith({ "lib/note-png.ts": "export const a = 1;\n" });

    const read = await mcp.callTool({
      name: "read_note",
      arguments: { vault, path: "lib/note-png.ts" },
    });

    expect(read.isError).toBe(true);
    expect(read.structuredContent).toEqual({ error: "not_a_note" });
    expect(read.content).toEqual([
      { type: "text", text: '"lib/note-png.ts" is not a note (`.md`); read it with read_file.' },
    ]);
  });

  test("reading a .md file that is not UTF-8 says it has no text", async () => {
    const { vault, mcp } = await agentWith({ "odd.md": new Uint8Array([0xff, 0xfe, 0x00]) });

    const read = await mcp.callTool({ name: "read_note", arguments: { vault, path: "odd.md" } });

    expect(read.isError).toBe(true);
    expect(read.structuredContent).toEqual({ error: "not_text" });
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

describe("files", () => {
  test("reads a text file that is not a note, and a note, with their versions", async () => {
    const { vault, mcp } = await agentWith(
      {
        "lib/supernote/note-png.ts": "export const 點 = 1;\n",
        Dockerfile: "FROM node\n",
        "日記/今天.md": "# 今天",
      },
      "read",
    );
    const listed = await mcp.callTool({ name: "list_notes", arguments: { vault } });

    const read = async (path: string) =>
      (await mcp.callTool({ name: "read_file", arguments: { vault, path } })).structuredContent;

    expect(await read("lib/supernote/note-png.ts")).toEqual({
      path: "lib/supernote/note-png.ts",
      kind: "text",
      content: "export const 點 = 1;\n",
      version: versionIn(listed, "lib/supernote/note-png.ts"),
    });
    expect(await read("Dockerfile")).toMatchObject({ kind: "text", content: "FROM node\n" });
    expect(await read("日記/今天.md")).toMatchObject({ kind: "text", content: "# 今天" });
  });
  test("gives an image as an image an agent can see", async () => {
    // The first bytes of a PNG: not UTF-8, so not text.
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const { vault, mcp } = await agentWith({ "圖/Photo.PNG": png }, "read");
    const listed = await mcp.callTool({ name: "list_notes", arguments: { vault } });

    const read = await mcp.callTool({
      name: "read_file",
      arguments: { vault, path: "圖/Photo.PNG" },
    });

    expect(read.isError).toBeFalsy();
    expect(read.content).toEqual([{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }]);
    expect(read.structuredContent).toEqual({
      path: "圖/Photo.PNG",
      kind: "image",
      mimeType: "image/png",
      size: 8,
      version: versionIn(listed, "圖/Photo.PNG"),
    });
  });
  test("gives any other file as its bytes, with a MIME type told by its extension", async () => {
    // Not UTF-8: a lone continuation byte.
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x80]);
    const { vault, mcp } = await agentWith({ "doc/報告.pdf": bytes, "data.bin": bytes }, "read");
    const listed = await mcp.callTool({ name: "list_notes", arguments: { vault } });

    const pdf = await mcp.callTool({
      name: "read_file",
      arguments: { vault, path: "doc/報告.pdf" },
    });
    const unknown = await mcp.callTool({
      name: "read_file",
      arguments: { vault, path: "data.bin" },
    });

    expect(pdf.isError).toBeFalsy();
    expect(pdf.content).toEqual([
      {
        type: "resource",
        resource: {
          uri: `kushi://${vault}/doc/%E5%A0%B1%E5%91%8A.pdf`,
          mimeType: "application/pdf",
          blob: "JVBERoA=",
        },
      },
    ]);
    expect(pdf.structuredContent).toEqual({
      path: "doc/報告.pdf",
      kind: "binary",
      mimeType: "application/pdf",
      size: 5,
      version: versionIn(listed, "doc/報告.pdf"),
    });
    expect(unknown.structuredContent).toMatchObject({
      kind: "binary",
      mimeType: "application/octet-stream",
    });
  });
  test("gives no content over its limit, with the file's size and the limit", async () => {
    // vitest.config.ts sets TEST_READ_LIMITS to 1,000 B of text, 2,000 B of image, 4,000 B else.
    const text = "a".repeat(1_001);
    const png = new Uint8Array(2_001).fill(0x89);
    const other = new Uint8Array(4_001).fill(0x80);
    const { vault, mcp } = await agentWith(
      {
        "big.ts": text,
        "big.md": text,
        "big.png": png,
        "big.pdf": other,
        "fits.pdf": other.subarray(1),
      },
      "read",
    );

    const read = async (path: string) =>
      await mcp.callTool({ name: "read_file", arguments: { vault, path } });

    const tooLarge = await read("big.ts");
    expect(tooLarge.isError).toBe(true);
    expect(tooLarge.structuredContent).toEqual({ error: "too_large", size: 1_001, limit: 1_000 });
    expect(tooLarge.content).toEqual([
      {
        type: "text",
        text: '"big.ts" is 1,001 bytes; read_file gives text of at most 1,000 bytes.',
      },
    ]);
    expect((await read("big.md")).structuredContent).toEqual({
      error: "too_large",
      size: 1_001,
      limit: 1_000,
    });
    expect((await read("big.png")).structuredContent).toEqual({
      error: "too_large",
      size: 2_001,
      limit: 2_000,
    });
    expect((await read("big.pdf")).structuredContent).toEqual({
      error: "too_large",
      size: 4_001,
      limit: 4_000,
    });
    expect((await read("fits.pdf")).structuredContent).toMatchObject({
      kind: "binary",
      size: 4_000,
    });
  });

  test("a file not there, or in a vault the grant does not list, is not found", async () => {
    const { vault, mcp } = await agentWith({ "a.ts": "x" }, "read");
    const other = await createVault(ownerToken, crypto.randomUUID());

    const answers = await Promise.all([
      mcp.callTool({ name: "read_file", arguments: { vault, path: "nope.ts" } }),
      mcp.callTool({ name: "read_file", arguments: { vault: other, path: "a.ts" } }),
    ]);

    for (const answer of answers) {
      expect(answer.isError).toBe(true);
      expect(answer.structuredContent).toEqual({ error: "not_found" });
    }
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

  test("does not find the task store (任務庫)", async () => {
    const { vault, mcp } = await agentWith({ ".kushi/tasks.json": "訂京都的旅館" }, "read");
    for (const query of ["旅館", "京都的旅館"]) {
      const found = await mcp.callTool({ name: "search", arguments: { vault, query } });
      expect(parsed(found, SEARCH)).toEqual({ hits: [] });
    }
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

/** The note at `path` as `read_note` gives it. */
const readNote = async (mcp: Client, vault: string, path: string) =>
  parsed(await mcp.callTool({ name: "read_note", arguments: { vault, path } }), NOTE);

describe("appending", () => {
  test("creates the note with the heading and the text when there is none", async () => {
    const { vault, mcp } = await agentWith({});

    const appended = await mcp.callTool({
      name: "append_note",
      arguments: { vault, path: "inbox/pebble.md", heading: "# records", text: "- 09:30 hello" },
    });

    const note = await readNote(mcp, vault, "inbox/pebble.md");
    expect(note.content).toBe("# records\n- 09:30 hello\n");
    expect(parsed(appended, APPENDED)).toEqual(
      expect.objectContaining({ version: note.version, created: true, headingAdded: true }),
    );
  });

  test("appends to a section, or adds the heading, the same as the API does", async () => {
    const before = "intro\n\n# records\n- one\n\n# later\n- x\n";
    const { vault, mcp } = await agentWith({ "mcp.md": before, "api.md": before });
    const both = async (heading: string, text: string) => ({
      mcp: await mcp.callTool({
        name: "append_note",
        arguments: { vault, path: "mcp.md", heading, text },
      }),
      api: await api(ownerToken, "POST", apiPaths.append(vault, "api.md"), { heading, text }),
    });

    const section = await both("# records", "- two");
    const added = await both("## new", "- a");

    const flags = ({ created, headingAdded }: z.infer<typeof APPENDED>) => ({
      created,
      headingAdded,
    });
    for (const { mcp: viaMcp, api: viaApi } of [section, added]) {
      expect(flags(parsed(viaMcp, APPENDED))).toEqual(flags(APPENDED.parse(await viaApi.json())));
    }
    expect(parsed(section.mcp, APPENDED)).toMatchObject({ created: false, headingAdded: false });
    expect(parsed(added.mcp, APPENDED)).toMatchObject({ created: false, headingAdded: true });
    const note = await readNote(mcp, vault, "mcp.md");
    expect(note.content).toBe("intro\n\n# records\n- one\n- two\n\n# later\n- x\n\n## new\n- a\n");
    expect(note.content).toBe((await readNote(mcp, vault, "api.md")).content);
    expect(parsed(added.mcp, APPENDED).version).toBe(note.version);
  });

  test("sent again with the same idempotency_key, answers as the first time and appends once", async () => {
    const { vault, mcp } = await agentWith({});
    const send = (key: string) =>
      mcp.callTool({
        name: "append_note",
        arguments: { vault, path: "log.md", heading: "# r", text: "- a", idempotency_key: key },
      });

    const first = await send("pebble-1");
    const again = await send("pebble-1");
    await send("pebble-2");

    expect(again.structuredContent).toEqual(first.structuredContent);
    expect((await readNote(mcp, vault, "log.md")).content).toBe("# r\n- a\n- a\n");
  });

  test("an append the API took with a key is not appended again over MCP with that key and token", async () => {
    const vault = await createVault(ownerToken, crypto.randomUUID());
    const agent = await registerMcpClient();
    const { access_token } = await authorize(owner, { access: "write", vaults: [vault] }, agent);
    const mcp = await mcpClient(access_token);
    const viaApi = await worker.default.fetch(`${ORIGIN}${apiPaths.append(vault, "log.md")}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${access_token}`,
        "Kushi-Api-Version": String(API_VERSION),
        "Content-Type": "application/json",
        "Idempotency-Key": "once",
      },
      body: JSON.stringify({ text: "- a" }),
    });

    const viaMcp = await mcp.callTool({
      name: "append_note",
      arguments: { vault, path: "log.md", text: "- a", idempotency_key: "once" },
    });

    expect(parsed(viaMcp, APPENDED)).toEqual(APPENDED.parse(await viaApi.json()));
    expect((await readNote(mcp, vault, "log.md")).content).toBe("- a\n");
  });

  test("refuses a heading that is not one, and a path that is not a note", async () => {
    const { vault, mcp } = await agentWith({});

    const answers = await Promise.all([
      mcp.callTool({
        name: "append_note",
        arguments: { vault, path: "log.md", heading: "records", text: "x" },
      }),
      mcp.callTool({ name: "append_note", arguments: { vault, path: "log.md", text: "" } }),
      mcp.callTool({ name: "append_note", arguments: { vault, path: "photo.png", text: "x" } }),
    ]);

    for (const answer of answers) {
      expect(answer.isError).toBe(true);
      expect(answer.structuredContent).toEqual({ error: "invalid_request" });
    }
    const listed = await mcp.callTool({ name: "list_notes", arguments: { vault } });
    expect(parsed(listed, LISTING).entries).toEqual([]);
  });
});

describe("moving, history and the trash", () => {
  test("renames a note, and the server rewrites the links to it", async () => {
    const { vault, mcp } = await agentWith({ "想法.md": "", "日記/a.md": "見 [[想法]]" });

    const moved = await mcp.callTool({
      name: "move",
      arguments: { vault, from: "想法.md", to: "舊/靈感.md" },
    });

    expect(parsed(moved, MOVED)).toEqual({ rewritten: ["日記/a.md"] });
    expect((await readNote(mcp, vault, "日記/a.md")).content).toBe("見 [[靈感]]");
    expect((await readNote(mcp, vault, "舊/靈感.md")).content).toBe("");
  });

  test("moves a folder with everything in it", async () => {
    const { vault, mcp } = await agentWith({ "日記/a.md": "a", "c.md": "[[日記/a]]" });

    await mcp.callTool({ name: "move", arguments: { vault, from: "日記", to: "週記" } });

    expect((await readNote(mcp, vault, "週記/a.md")).content).toBe("a");
    expect((await readNote(mcp, vault, "c.md")).content).toBe("[[週記/a]]");
  });

  test("moving onto a path that is taken is refused, and moves nothing", async () => {
    const { vault, mcp } = await agentWith({ "a.md": "a", "b.md": "b" });

    const moved = await mcp.callTool({
      name: "move",
      arguments: { vault, from: "a.md", to: "b.md" },
    });

    expect(moved.isError).toBe(true);
    expect(moved.structuredContent).toEqual(expect.objectContaining({ error: "already_exists" }));
    expect((await readNote(mcp, vault, "a.md")).content).toBe("a");
  });

  test("shows a note's history, reads an older version, and restores it", async () => {
    const { vault, mcp } = await agentWith({ "a.md": "好的" });
    const { version } = await readNote(mcp, vault, "a.md");
    await mcp.callTool({
      name: "write_note",
      arguments: { vault, path: "a.md", content: "改壞的", version },
    });

    const history = parsed(
      await mcp.callTool({ name: "note_history", arguments: { vault, path: "a.md" } }),
      HISTORY,
    );
    const older = history.versions[1];
    const read = await mcp.callTool({
      name: "read_note_version",
      arguments: { vault, path: "a.md", id: older?.id ?? "" },
    });
    const current = await readNote(mcp, vault, "a.md");
    const restored = await mcp.callTool({
      name: "restore_note_version",
      arguments: { vault, path: "a.md", id: older?.id ?? "", version: current.version },
    });

    // The owner wrote the first version, the agent the second: another device, another version.
    expect(history.versions).toHaveLength(2);
    expect(Number.isNaN(Date.parse(older?.savedAt ?? ""))).toBe(false);
    expect(parsed(read, VERSION)).toEqual({ path: "a.md", id: older?.id, content: "好的" });
    expect((await readNote(mcp, vault, "a.md")).content).toBe("好的");
    expect(parsed(restored, WRITTEN).version).toBe((await readNote(mcp, vault, "a.md")).version);
  });

  test("restoring a version over a note changed since is refused", async () => {
    const { vault, mcp } = await agentWith({ "a.md": "一" });
    const { version } = await readNote(mcp, vault, "a.md");
    const [first] = parsed(
      await mcp.callTool({ name: "note_history", arguments: { vault, path: "a.md" } }),
      HISTORY,
    ).versions;
    await mcp.callTool({
      name: "write_note",
      arguments: { vault, path: "a.md", content: "二", version },
    });

    const restored = await mcp.callTool({
      name: "restore_note_version",
      arguments: { vault, path: "a.md", id: first?.id ?? "", version },
    });

    expect(restored.isError).toBe(true);
    expect(restored.structuredContent).toEqual(
      expect.objectContaining({ error: "version_conflict" }),
    );
    expect((await readNote(mcp, vault, "a.md")).content).toBe("二");
  });

  test("a deleted note is in the trash, and comes back from it", async () => {
    const { vault, mcp } = await agentWith({ "日記/a.md": "留著" });
    const { version } = await readNote(mcp, vault, "日記/a.md");
    await mcp.callTool({ name: "delete_note", arguments: { vault, path: "日記/a.md", version } });

    const trash = parsed(await mcp.callTool({ name: "list_trash", arguments: { vault } }), TRASH);
    const restored = await mcp.callTool({
      name: "restore_from_trash",
      arguments: { vault, id: trash.files[0]?.id ?? "" },
    });
    const again = await mcp.callTool({
      name: "restore_from_trash",
      arguments: { vault, id: trash.files[0]?.id ?? "" },
    });

    expect(trash.files.map((file) => file.path)).toEqual(["日記/a.md"]);
    expect(parsed(restored, UNTRASHED).path).toBe("日記/a.md");
    expect((await readNote(mcp, vault, "日記/a.md")).content).toBe("留著");
    expect(again.isError).toBe(true);
    expect(again.structuredContent).toEqual({ error: "not_in_trash" });
  });

  test("with read access, history and the trash can be seen", async () => {
    const { vault, mcp } = await agentWith({ "a.md": "a" }, "read");

    const history = await mcp.callTool({
      name: "note_history",
      arguments: { vault, path: "a.md" },
    });
    const trash = await mcp.callTool({ name: "list_trash", arguments: { vault } });

    expect(parsed(history, HISTORY).versions).toHaveLength(1);
    expect(parsed(trash, TRASH).files).toEqual([]);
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
      mcp.callTool({ name: "move", arguments: { vault, from: "keep.md", to: "moved.md" } }),
      mcp.callTool({
        name: "restore_note_version",
        arguments: { vault, path: "keep.md", id: "1", version },
      }),
      mcp.callTool({ name: "restore_from_trash", arguments: { vault, id: "1" } }),
      mcp.callTool({ name: "append_note", arguments: { vault, path: "keep.md", text: "x" } }),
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
