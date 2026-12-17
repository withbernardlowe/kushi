// The live connection (即時推送): a WebSocket on which a vault's Durable
// Object pushes its change log as it grows. A browser cannot send a bearer
// token with a WebSocket, and a token in a URL ends up in logs, so the
// client first gets a ticket through the API (POST /api/vaults/:id/live,
// with its token, checked like any request) and shows that here. A ticket
// lasts a minute and opens one connection.
import type { Env } from "../env.ts";

/** The URL `apiPaths.live` in @kushi/core/sync/http-server-vault.ts makes. */
const LIVE_ROUTE = /^\/live\/vaults\/([^/]+)$/;

/** Hands a live connection to its vault's object; undefined for any other request. */
export const liveRoute = async (request: Request, env: Env): Promise<Response | undefined> => {
  const route = LIVE_ROUTE.exec(new URL(request.url).pathname);
  if (route?.[1] === undefined) return undefined;
  if (request.headers.get("Upgrade") !== "websocket") {
    return new Response("A live connection is a WebSocket.", { status: 426 });
  }
  const vaultId = decodeURIComponent(route[1]);
  return env.VAULT.get(env.VAULT.idFromName(vaultId)).fetch(request);
};
