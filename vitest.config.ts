// The Vitest projects of every package in the workspace; `pnpm check` runs
// them from here in one go. Which files go to which project, and the browser
// options, live in scripts/test-projects.ts. The browser projects build with
// the app's own Vite config (apps/web/vite.config.ts).
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";
import { browserCommands } from "./scripts/browser-commands.ts";
import { testProjects } from "./scripts/test-projects.ts";
import { traceCommands, tracingRequested } from "./scripts/trace.ts";

// The browser tests run in Chromium. KUSHI_TEST_BROWSER=firefox runs them in
// Firefox instead; CI does that in a job of its own, so `pnpm check` stays as
// fast as one browser allows. Tests that need Chromium skip themselves
// elsewhere (see docs/agents/testing.md).
const browserFromEnv = process.env["KUSHI_TEST_BROWSER"] ?? "";
const testBrowserName = browserFromEnv === "" ? "chromium" : browserFromEnv;
if (testBrowserName !== "chromium" && testBrowserName !== "firefox") {
  throw new Error(`KUSHI_TEST_BROWSER is "${testBrowserName}"; use chromium or firefox.`);
}

// KUSHI_TRACE=1 makes the performance tests record a Chromium trace of each
// scenario into .vitest/traces/ (see docs/agents/testing.md). Tracing is
// browser-wide, so test files then run one at a time.
const tracing = tracingRequested(process.env["KUSHI_TRACE"]);
if (tracing && testBrowserName !== "chromium") {
  throw new Error("KUSHI_TRACE records Chromium traces; unset KUSHI_TEST_BROWSER or KUSHI_TRACE.");
}

// Playwright ships only an x64 Chromium for Windows. On Windows on ARM it runs
// emulated, so there the browser tests use the native Edge, which is Chromium
// too: comparing the editor's versions should measure native speed, and
// emulation makes the tests much slower.
const browserProvider =
  testBrowserName === "chromium" && process.platform === "win32" && process.arch === "arm64"
    ? playwright({ launchOptions: { channel: "msedge" } })
    : playwright();

export default defineConfig({
  test: {
    projects: testProjects({
      browserName: testBrowserName,
      tracing,
      provider: browserProvider,
      commands: { ...browserCommands, ...traceCommands },
      // The server's tests run in workerd with the Worker that wrangler.jsonc
      // describes. They never reach Cloudflare's network.
      serverPlugins: [
        cloudflareTest({
          wrangler: { configPath: "./wrangler.jsonc" },
          remoteBindings: false,
          // Stand-ins for the registration codes production keeps as secrets.
          miniflare: {
            bindings: { SETUP_CODE: "test-setup-code", RECOVERY_CODE: "test-recovery-code" },
          },
        }),
      ],
    }),
  },
});
