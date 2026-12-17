/// <reference types="vite-plugin-pwa/vanillajs" />

interface ImportMetaEnv {
  /** Short hash of the commit this build came from; set by `define` in vite.config.ts. */
  readonly VITE_COMMIT_SHORT: string;
}
