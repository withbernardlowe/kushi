// The Vitest projects of every package in the workspace; `pnpm check` runs
// them from here in one go. Which files go to which project, and the browser
// options, live in scripts/test-projects.ts. The browser projects build with
// the app's own Vite config (apps/web/vite.config.ts).
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";
import { browserCommands } from "./scripts/browser-commands.ts";
import { runsInCi } from "./scripts/ci.ts";
import { browserLaunchOptions, testProjects } from "./scripts/test-projects.ts";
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

const browserProvider = playwright({
  launchOptions: browserLaunchOptions(testBrowserName, process.platform, process.arch),
});

export default defineConfig({
  test: {
    // The server logs one line for each request; a test that looks at them captures them.
    onConsoleLog: (log) => (log.startsWith('{"_tag":"ServerRequest"') ? false : undefined),
    projects: testProjects({
      browserName: testBrowserName,
      tracing,
      // In CI a failed test gets one retry (see scripts/test-projects.ts).
      ci: runsInCi(process.env["CI"]),
      provider: browserProvider,
      commands: { ...browserCommands, ...traceCommands },
      // The server's tests run in workerd with the Worker that wrangler.jsonc
      // describes. They never reach Cloudflare's network.
      serverPlugins: [
        cloudflareTest({
          wrangler: { configPath: "./wrangler.jsonc" },
          remoteBindings: false,
          // Stand-ins for the registration codes production keeps as secrets,
          // and size limits small enough that tests need not send 100 MB.
          miniflare: {
            bindings: {
              SETUP_CODE: "test-setup-code",
              RECOVERY_CODE: "test-recovery-code",
              TEST_SIZE_LIMITS: { note: 16_384, unhashedUpload: 32_768, attachment: 49_152 },
              TEST_READ_LIMITS: { text: 1_000, image: 2_000, other: 4_000 },
            },
          },
        }),
      ],
    }),
  },
});
