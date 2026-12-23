// Bundles the CLI into dist/kushi.js, for npm. The Diagnostic Log (診斷紀錄)
// says which commit an event comes from, so the bundle is told its own.
import { execFileSync } from "node:child_process";
import { build } from "esbuild";

// As apps/web/vite.config.ts does.
const shaFromEnv = process.env["KUSHI_COMMIT_SHA"] ?? "";
const commit =
  shaFromEnv === ""
    ? execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()
    : shaFromEnv;

await build({
  absWorkingDir: import.meta.dirname,
  entryPoints: ["src/main.ts"],
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  outfile: "dist/kushi.js",
  banner: { js: "#!/usr/bin/env node" },
  define: { "process.env.KUSHI_CLI_COMMIT": JSON.stringify(commit) },
  logLevel: "info",
});
