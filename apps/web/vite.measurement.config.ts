// Builds the measurement page (src/app/measurement/) on its own, for
// `pnpm perf:compare`: `vite build --config vite.measurement.config.ts
// --outDir <dir>`. Not part of the app's build.
import { defineConfig } from "vite";

export default defineConfig({
  root: "src/app/measurement",
  // The page is served from the root of a made-up origin (scripts/perf/compare.ts).
  base: "/",
  logLevel: "warn",
  build: { emptyOutDir: true },
});
