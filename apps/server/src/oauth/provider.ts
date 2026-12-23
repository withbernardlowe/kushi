// The server as its own OAuth 2.1 authorization server and the resource
// server of its API (ADR 0012), with @cloudflare/workers-oauth-provider.
// Every token is bound to one resource, and the resource is an absolute URL,
// so the provider is built for the origin a request came to: one Worker
// serves production and each PR preview under different hostnames.
import {
  getOAuthApi,
  OAuthProvider,
  type OAuthHelpers,
  type OAuthProviderOptions,
} from "@cloudflare/workers-oauth-provider";
import type { Env } from "../env.ts";
import { ApiHandler } from "../api/routes.ts";
import { MCP_ROUTE, McpHandler } from "../mcp/handler.ts";
import { SCOPES } from "./grant.ts";

/** The routes the provider answers or advertises. */
export const OAUTH_ROUTES = {
  authorize: "/authorize",
  token: "/oauth/token",
  register: "/oauth/register",
  api: "/api/",
  mcp: MCP_ROUTE,
} as const;

/** What the server does for everything that is not the provider's own. */
export type SiteHandler = (request: Request, env: Env, oauth: OAuthHelpers) => Promise<Response>;

const optionsFor = (origin: string, site: SiteHandler): OAuthProviderOptions => {
  const options: OAuthProviderOptions = {
    apiHandlers: { [OAUTH_ROUTES.api]: ApiHandler, [OAUTH_ROUTES.mcp]: McpHandler },
    defaultHandler: {
      fetch: async (request, env) => site(request, env, getOAuthApi(options, env)),
    },
    authorizeEndpoint: OAUTH_ROUTES.authorize,
    tokenEndpoint: OAUTH_ROUTES.token,
    // MCP clients register themselves; the app and the CLI use their
    // client ID metadata documents (./clients.ts).
    clientRegistrationEndpoint: OAUTH_ROUTES.register,
    clientIdMetadataDocumentEnabled: true,
    scopesSupported: [...SCOPES],
    // Without the description, which may hold what the client sent.
    onError: ({ status, code }) => {
      // oxlint-disable-next-line no-console -- the owner sees in Workers Logs what the provider refused
      console.warn(`OAuth error response: ${status} ${code}`);
    },
    // The bare origin, so one token covers the API and MCP.
    resourceMetadata: { resource: origin, authorization_servers: [origin] },
  };
  return options;
};

const providers = new Map<string, OAuthProvider>();

/** The provider for requests to `origin`. */
export const oauthProvider = (origin: string, site: SiteHandler): OAuthProvider => {
  const known = providers.get(origin);
  if (known !== undefined) return known;
  const provider = new OAuthProvider(optionsFor(origin, site));
  providers.set(origin, provider);
  return provider;
};

/** The provider's helpers for requests to `origin`, outside its own handlers. */
export const oauthHelpers = (origin: string, env: Env, site: SiteHandler): OAuthHelpers =>
  getOAuthApi(optionsFor(origin, site), env);
