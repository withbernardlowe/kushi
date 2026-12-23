// @kushi/server: the Worker. It answers the server's own routes and hands
// everything else to the app's static files, so one URL is a whole Kushi.
// The OAuth provider stands in front: it answers its own endpoints and the
// API (with a valid bearer token), and passes the rest to `site`. In front
// of it, `trackGrants` catches refresh tokens used again and notes when
// each grant was last used. Requests with an integration key never reach
// the provider: `keyRequest` answers them first (ADR 0014). Around it all,
// `loggingRequest` puts each request in the Diagnostic Log (ADR 0019).
import { API_VERSION } from "@kushi/core/sync/protocol.ts";
import { keyRequest } from "./access/key-requests.ts";
import { authPage } from "./auth/pages.ts";
import { authRoute } from "./auth/routes.ts";
import { loggingRequest } from "./diagnostics/request-log.ts";
import type { Env } from "./env.ts";
import { answeringOwnDocuments, clientDocument } from "./oauth/clients.ts";
import { authorizePage } from "./oauth/consent.ts";
import { liveRoute } from "./vault/live.ts";
import { trackGrants } from "./oauth/grants.ts";
import { oauthHelpers, oauthProvider, type SiteHandler } from "./oauth/provider.ts";

export { AccountObject } from "./auth/account-object.ts";
export { VaultObject } from "./vault/vault-object.ts";

const site: SiteHandler = async (request, env, oauth) => {
  const url = new URL(request.url);
  if (url.pathname === "/.well-known/kushi") {
    // Any Kushi app checks the version before signing in, from any origin.
    return Response.json(
      { apiVersion: API_VERSION },
      { headers: { "Access-Control-Allow-Origin": "*" } },
    );
  }
  return (
    clientDocument(request) ??
    (await liveRoute(request, env)) ??
    (await authorizePage(request, env, oauth)) ??
    (await authRoute(request, env, oauth)) ??
    (await authPage(request, env, oauth)) ??
    (env.ASSETS === undefined
      ? new Response("Not found", { status: 404 })
      : env.ASSETS.fetch(request))
  );
};

// The origins this Worker has served. The OAuth provider fetches the app's
// and the CLI's documents on them, and those fetches are answered here.
const served = new Set<string>();
globalThis.fetch = answeringOwnDocuments(globalThis.fetch.bind(globalThis), served);

export default {
  fetch: (request, env, ctx) =>
    loggingRequest(request, env, ctx, async () => {
      const origin = new URL(request.url).origin;
      served.add(origin);
      const withKey = await keyRequest(request, env, ctx);
      if (withKey !== undefined) return withKey;
      return trackGrants(request, env, ctx, oauthProvider(origin, site), () =>
        oauthHelpers(origin, env, site),
      );
    }),
} satisfies ExportedHandler<Env>;
