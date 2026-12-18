// What one MCP request may touch: the OAuth grant behind its token, and the
// answers tools give. Every tool goes through `openVault`, which checks the
// vault and the scope the same way the API does (../oauth/grant.ts).
import type { OAuthResourceAuth } from "@cloudflare/workers-oauth-provider";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { match } from "@kushi/core/lib/result/index.ts";
import type { ErrorBody } from "@kushi/core/sync/http-server-vault.ts";
import type { Env } from "../env.ts";
import { type GrantProps, type Scope, vaultAccess } from "../oauth/grant.ts";
import type { VaultObject } from "../vault/vault-object.ts";

/** The grant behind the token of the request a tool answers. */
export type McpGrant = {
  readonly env: Env;
  readonly auth: OAuthResourceAuth;
  readonly props: GrantProps;
};

/** A tool's answer: `value` as structured content, and as JSON text for clients that read only text. */
export const success = (value: Record<string, unknown>): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value,
});

/**
 * Why a tool refused: an error of the sync protocol, or one only tools have
 * (a path that cannot be in a vault, a file that is not UTF-8 text, arguments
 * the API would answer `invalid_request` to).
 */
export type ToolError =
  | Pick<ErrorBody, "error" | "current">
  | { readonly error: "invalid_path" | "not_text" | "invalid_request" };

/** A tool's refusal: its error code, and a sentence an agent can act on. */
export const failure = (body: ToolError, message: string): CallToolResult => ({
  content: [{ type: "text", text: message }],
  structuredContent: { ...body },
  isError: true,
});

export type VaultStub = DurableObjectStub<VaultObject>;

/**
 * The vault `id`, when the grant covers it with the scope `need`; otherwise
 * the refusal to answer with. A vault the grant does not cover is not found,
 * so a client cannot tell it from one that does not exist.
 */
export const openVault = async (
  grant: McpGrant,
  id: string,
  need: Scope,
): Promise<{ readonly vault: VaultStub } | { readonly refusal: CallToolResult }> => {
  const access = await vaultAccess(grant.env, grant.auth, grant.props, id, need);
  return match(access, {
    Allowed: () => ({ vault: grant.env.VAULT.get(grant.env.VAULT.idFromName(id)) }),
    NotGranted: () => ({
      refusal: failure({ error: "not_found" }, `No vault "${id}" is shared with you.`),
    }),
    InsufficientScope: () => ({
      refusal: failure(
        { error: "forbidden" },
        `You may only read vault "${id}". Ask the user to grant write access.`,
      ),
    }),
  });
};
