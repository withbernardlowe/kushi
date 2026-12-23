/// <reference types="vite-plugin-pwa/vanillajs" />

interface ImportMetaEnv {
  /** Short hash of the commit this build came from; set by `define` in vite.config.ts. */
  readonly VITE_COMMIT_SHORT: string;
  /** The same commit, whole; set by `define` in vite.config.ts. */
  readonly VITE_COMMIT: string;
  /** Where this build is deployed: "production" or "preview"; set by `define` in vite.config.ts. */
  readonly VITE_ENVIRONMENT: "production" | "preview";
}
