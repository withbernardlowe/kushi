import type { VaultObject } from "./vault/vault-object.ts";

// What wrangler.jsonc gives the Worker, declared where the Workers types look
// for it, so `env` and `exports` from `cloudflare:workers` are typed too.
declare global {
  namespace Cloudflare {
    interface Env {
      /** The app's static files (apps/web/dist). */
      readonly ASSETS: Fetcher;
      /** One Durable Object per vault. */
      readonly VAULT: DurableObjectNamespace<VaultObject>;
    }
    interface GlobalProps {
      mainModule: typeof import("./index.ts");
      durableNamespaces: "VaultObject";
    }
  }
}

/** The bindings wrangler.jsonc gives the Worker. */
export type Env = Cloudflare.Env;
