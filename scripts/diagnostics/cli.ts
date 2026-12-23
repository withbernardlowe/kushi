// What `pnpm diagnostics` runs: diagnostics.ts with the real network and settings.
import { readFileSync } from "node:fs";
import * as http from "node:http";
import { isRecord } from "../../packages/core/src/lib/record/index.ts";
import { parseJsonc } from "../jsonc.ts";
import { runDiagnostics } from "./diagnostics.ts";

/** The origin production is deployed at: the first Custom Domain in wrangler.jsonc that is on. */
const deployedApp = (): string => {
  const config = parseJsonc(readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8"));
  const routes = isRecord(config) && Array.isArray(config["routes"]) ? config["routes"] : [];
  const route = routes.filter(isRecord).find(({ enabled }) => enabled !== false);
  if (typeof route?.["pattern"] !== "string") throw new Error("wrangler.jsonc has no domain");
  return `https://${route["pattern"]}`;
};

// A sandbox may let requests out only through the proxy in HTTPS_PROXY, which
// fetch leaves aside unless told; older releases of Node 24 cannot be told here.
if ("setGlobalProxyFromEnv" in http) http.setGlobalProxyFromEnv();

process.exitCode = await runDiagnostics(process.argv.slice(2), {
  env: process.env,
  fetch: (url, init) => fetch(url, init),
  now: () => Date.now(),
  app: deployedApp(),
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
});
