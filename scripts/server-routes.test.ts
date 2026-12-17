import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { serverRoutePatterns, serverRoutes } from "./server-routes.ts";

// Workbox tests a navigation's pathname plus search against the denylist.
const denied = (patterns: readonly RegExp[], url: string): boolean =>
  patterns.some((pattern) => pattern.test(url));

describe("the service worker leaves server routes to the server", () => {
  test("a route with a wildcard covers every path under it, with or without a query", () => {
    const patterns = serverRoutePatterns(["/oauth/*"]);

    expect(denied(patterns, "/oauth/token")).toBe(true);
    expect(denied(patterns, "/oauth/clients/app.json?x=1")).toBe(true);
    expect(denied(patterns, "/oauth")).toBe(false);
    expect(denied(patterns, "/oauth-callback?code=1")).toBe(false);
  });

  test("a route without a wildcard covers that path only, with or without a query", () => {
    const patterns = serverRoutePatterns(["/authorize"]);

    expect(denied(patterns, "/authorize")).toBe(true);
    expect(denied(patterns, "/authorize?response_type=code&state=x")).toBe(true);
    expect(denied(patterns, "/authorized")).toBe(false);
    expect(denied(patterns, "/notes/authorize")).toBe(false);
  });

  test("dots and other characters in a route are literal", () => {
    const patterns = serverRoutePatterns(["/.well-known/*"]);

    expect(denied(patterns, "/.well-known/kushi")).toBe(true);
    expect(denied(patterns, "/xwell-known/kushi")).toBe(false);
  });

  test("the routes are wrangler.jsonc's run_worker_first, so the two lists cannot drift", () => {
    const routes = serverRoutes(readFileSync("wrangler.jsonc", "utf8"));

    expect(routes).toContain("/authorize");
    expect(routes).toContain("/login");
    expect(routes).toContain("/setup");
    expect(routes).toContain("/account");
    // The app's own pages stay with the service worker, offline included.
    expect(denied(serverRoutePatterns(routes), "/")).toBe(false);
    expect(denied(serverRoutePatterns(routes), "/oauth-callback?code=1&state=x")).toBe(false);
  });
});
