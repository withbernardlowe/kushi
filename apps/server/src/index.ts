// @kushi/server: the Worker. It answers the server's own routes and hands
// everything else to the app's static files, so one URL is a whole Kushi.
import { API_VERSION } from "@kushi/core/sync/protocol.ts";
import { authPage } from "./auth/pages.ts";
import { authRoute } from "./auth/routes.ts";
import type { Env } from "./env.ts";

export { AccountObject } from "./auth/account-object.ts";
export { VaultObject } from "./vault/vault-object.ts";

export default {
  fetch: async (request, env) => {
    const url = new URL(request.url);
    if (url.pathname === "/.well-known/kushi") {
      return Response.json({ apiVersion: API_VERSION });
    }
    return (
      (await authRoute(request, env)) ??
      (await authPage(request, env)) ??
      (env.ASSETS === undefined
        ? new Response("Not found", { status: 404 })
        : env.ASSETS.fetch(request))
    );
  },
} satisfies ExportedHandler<Env>;
