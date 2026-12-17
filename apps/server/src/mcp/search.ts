// The MCP tool for searching a vault's notes, with read access.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { MAX_MATCHES_PER_NOTE, MAX_SEARCH_HITS } from "@kushi/core/sync/search.ts";
import { type McpGrant, openVault, success } from "./grant.ts";

export const registerSearchTools = (server: McpServer, grant: McpGrant): void => {
  server.registerTool(
    "search",
    {
      description:
        "Finds the notes whose text contains `query`, ignoring case; any length " +
        "works, a two-character Chinese word too. Attachments are not searched. " +
        `Gives up to ${MAX_SEARCH_HITS} notes, the most hits first, each with how often ` +
        `the query occurs and its first ${MAX_MATCHES_PER_NOTE} lines that hold it ` +
        "(line numbers from 1, long lines cut to the text around the match).",
      inputSchema: z.object({
        vault: z.string().describe("The vault's ID, from list_vaults."),
        query: z.string().min(1).describe("The text to find, as it is: no query syntax."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ vault: id, query }) => {
      const opened = await openVault(grant, id, "read");
      if ("refusal" in opened) return opened.refusal;
      return success({ hits: await opened.vault.search(query) });
    },
  );
};
