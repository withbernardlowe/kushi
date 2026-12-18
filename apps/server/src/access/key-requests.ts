// Requests that carry an integration key (ADR 0014). They never reach the
// OAuth provider, which knows only its own tokens: the Worker answers them
// here, in front of it. A key works on the API alone; /mcp refuses it.
import { answerApi } from "../api/routes.ts";
import { accounts } from "../auth/session.ts";
import type { Env } from "../env.ts";
import { OAUTH_ROUTES } from "../oauth/provider.ts";
import { reply } from "../reply.ts";
import { isIntegrationKey } from "./integration-keys.ts";

const bearer = (request: Request): string | undefined => {
  const header = request.headers.get("Authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice("Bearer ".length) : undefined;
};

const isMcp = (path: string): boolean =>
  path === OAUTH_ROUTES.mcp || path.startsWith(`${OAUTH_ROUTES.mcp}/`);

/** A key that does not work: unknown, revoked, or expired. The service should stop, not retry. */
const unauthenticated = (): Response =>
  reply(
    401,
    {
      error: "invalid_token",
      error_description: "The integration key is revoked, expired, or unknown.",
    },
    { "WWW-Authenticate": 'Bearer error="invalid_token"' },
  );

/**
 * Answers the request if it carries an integration key to the API or MCP;
 * undefined for every other request, which goes on to the OAuth provider.
 */
export const keyRequest = async (
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response | undefined> => {
  const token = bearer(request);
  if (token === undefined || !isIntegrationKey(token)) return undefined;
  const path = new URL(request.url).pathname;
  const toApi = path.startsWith(OAUTH_ROUTES.api);
  if (!toApi && !isMcp(path)) return undefined;
  const store = accounts(env);
  const key = await store.activeKey(token);
  if (key === undefined) return unauthenticated();
  if (!toApi) return reply(403, { error: "forbidden" });
  const response = await answerApi(request, env, {
    _tag: "IntegrationKey",
    accountId: key.accountId,
    keyId: key.id,
    reach: key.reach,
    abilities: key.abilities,
  });
  // Only a request the key could make, and that succeeded, counts as a use.
  if (response.ok) ctx.waitUntil(store.keyUsed(key.id));
  return response;
};
