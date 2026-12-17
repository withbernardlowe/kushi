// The paths the Worker answers itself (wrangler.jsonc's assets.run_worker_first),
// turned into the service worker's navigateFallbackDenylist. Without it the
// app's service worker answers every navigation with the cached index.html,
// so a browser that has the app installed never reaches /authorize, /login,
// /setup or /account on the same origin.

import { isRecord } from "../packages/core/src/lib/record/index.ts";
import { parseJsonc } from "./jsonc.ts";

/** wrangler.jsonc's `assets.run_worker_first`. Throws when it is missing: the build cannot go on without it. */
export const serverRoutes = (wranglerJsonc: string): readonly string[] => {
  const config = parseJsonc(wranglerJsonc);
  const assets = isRecord(config) ? config["assets"] : undefined;
  const routes = isRecord(assets) ? assets["run_worker_first"] : undefined;
  if (!Array.isArray(routes) || !routes.every((route) => typeof route === "string")) {
    throw new Error("wrangler.jsonc has no assets.run_worker_first list of paths");
  }
  return routes;
};

const escape = (text: string): string => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&");

/**
 * One pattern per route, matched against a navigation's pathname plus search
 * (what Workbox tests): `*` stands for the rest of the path, as in
 * run_worker_first; any query string may follow.
 */
export const serverRoutePatterns = (routes: readonly string[]): RegExp[] =>
  routes.map((route) => new RegExp(`^${route.split("*").map(escape).join(".*")}(?:\\?.*)?$`));
