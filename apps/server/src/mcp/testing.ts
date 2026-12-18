// MCP for the server's tests: an MCP client that registers itself with
// dynamic client registration, the way Claude or another agent would, then
// talks to /mcp with the MCP SDK's own client over streamable HTTP.
import { exports as worker } from "cloudflare:workers";
import {
  type CallToolResult,
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { z } from "zod";
import { panic } from "@kushi/core/lib/result/index.ts";
import { type Client as OAuthClient, ORIGIN } from "../oauth/testing.ts";

/** Registers an MCP client at /oauth/register; returns its client ID and redirect URI. */
export const registerMcpClient = async (name = "Test agent"): Promise<OAuthClient> => {
  const redirectUri = "http://127.0.0.1:33418/callback";
  const response = await worker.default.fetch(`${ORIGIN}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  if (!response.ok) panic(`Registering failed: HTTP ${response.status} ${await response.text()}`);
  const { client_id } = await response.json<{ client_id: string }>();
  return { clientId: client_id, redirectUri };
};

/**
 * An MCP client connected to the Worker's /mcp with `token`; with `origin`,
 * from a web page on that origin, as a browser sends it.
 */
export const mcpClient = async (token: string, origin?: string): Promise<Client> => {
  const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
    fetch: async (input, init) => {
      const request = new Request(input, init);
      if (origin !== undefined) request.headers.set("Origin", origin);
      return worker.default.fetch(request);
    },
    authProvider: { token: async () => token },
  });
  const client = new Client({ name: "kushi-test", version: "0.0.0" });
  await client.connect(transport);
  return client;
};

/** A tool's structured answer, as `schema` says it is; a test fails when it is not. */
export const parsed = <T>(result: CallToolResult, schema: z.ZodType<T>): T =>
  schema.parse(result.structuredContent);

/** What `list_vaults` answers. */
export const VAULTS = z.object({ vaults: z.array(z.object({ id: z.string(), name: z.string() })) });

/** What `list_notes` answers. */
export const LISTING = z.object({
  entries: z.array(
    z.object({
      kind: z.enum(["file", "folder"]),
      path: z.string(),
      version: z.string().optional(),
    }),
  ),
});

/** What `read_note` answers. */
export const NOTE = z.object({ path: z.string(), content: z.string(), version: z.string() });

/** What `write_note` and `create_note` answer. */
export const WRITTEN = z.object({ version: z.string() });

/** What `search` answers. */
export const SEARCH = z.object({
  hits: z.array(
    z.object({
      path: z.string(),
      count: z.number(),
      matches: z.array(z.object({ line: z.number(), text: z.string() })),
    }),
  ),
});

/** What `move` answers. */
export const MOVED = z.object({ rewritten: z.array(z.string()) });

/** What `note_history` answers. */
export const HISTORY = z.object({
  versions: z.array(z.object({ id: z.string(), savedAt: z.string(), hash: z.string() })),
});

/** What `read_note_version` answers. */
export const VERSION = z.object({ path: z.string(), id: z.string(), content: z.string() });

/** What `list_trash` answers. */
export const TRASH = z.object({
  files: z.array(z.object({ id: z.string(), path: z.string(), deletedAt: z.string() })),
});

/** What `restore_from_trash` answers. */
export const UNTRASHED = z.object({ path: z.string(), version: z.string() });

/** What `append_note` answers: what the API's append answers. */
export const APPENDED = z.object({
  version: z.string(),
  hash: z.string(),
  created: z.boolean(),
  headingAdded: z.boolean(),
});
