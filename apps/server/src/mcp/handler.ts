// MCP at /mcp, behind the OAuth provider like the API: the provider has
// checked the bearer token, and its grant decides what the tools may touch.
// Stateless streamable HTTP with the Agents SDK's `createMcpHandler`, so a
// fresh MCP server per request holds that request's grant.
import { WorkerEntrypoint } from "cloudflare:workers";
import type { OAuthResourceContext } from "@cloudflare/workers-oauth-provider";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { loggingTools } from "../diagnostics/request-log.ts";
import { grantCredential } from "../oauth/grant.ts";
import { registerFileTools } from "./files.ts";
import type { McpGrant } from "./grant.ts";
import { registerHistoryTools } from "./history.ts";
import { registerNoteTools } from "./notes.ts";
import { registerSearchTools } from "./search.ts";

export const MCP_ROUTE = "/mcp";

/** The MCP server for one request, with every tool the grant's client may call. */
const kushiMcpServer = (grant: McpGrant, request: Request): McpServer => {
  const server = new McpServer({ name: "kushi", version: "1.0.0" });
  loggingTools(server, request);
  registerNoteTools(server, grant);
  registerFileTools(server, grant);
  registerSearchTools(server, grant);
  registerHistoryTools(server, grant);
  return server;
};

/** The MCP endpoint's handler, behind the OAuth provider. */
export class McpHandler extends WorkerEntrypoint {
  declare readonly ctx: OAuthResourceContext<Record<string, unknown>>;

  override async fetch(request: Request): Promise<Response> {
    const credential = grantCredential(this.ctx.auth, this.ctx.props);
    if (credential === undefined) return Response.json({ error: "forbidden" }, { status: 403 });
    const grant: McpGrant = { env: this.env, credential };
    const handler = createMcpHandler(() => kushiMcpServer(grant, request), {
      route: MCP_ROUTE,
      // The OAuth provider answers CORS for any origin, as for the API: a
      // bearer token is no ambient credential, so a page on another origin
      // can only use a token it already holds.
      corsOptions: false,
      allowedOriginHostnames: "*",
    });
    return handler.fetch(request);
  }
}
