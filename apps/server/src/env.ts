import type { SizeLimits } from "@kushi/core/sync/limits.ts";
import type { AccountObject } from "./auth/account-object.ts";
import type { ReadLimits } from "./mcp/files.ts";
import type { VaultObject } from "./vault/vault-object.ts";

// What wrangler.jsonc gives the Worker, declared where the Workers types look
// for it, so `env` and `exports` from `cloudflare:workers` are typed too.
declare global {
  namespace Cloudflare {
    interface Env {
      /**
       * The app's static files (apps/web/dist). Missing when the deploy
       * wizard's "server only" choice deployed the server without the app.
       */
      readonly ASSETS?: Fetcher;
      /** One Durable Object per vault. */
      readonly VAULT: DurableObjectNamespace<VaultObject>;
      /** The server's accounts and their passkeys, in one Durable Object. */
      readonly ACCOUNTS: DurableObjectNamespace<AccountObject>;
      /** OAuth clients, grants and tokens, kept by @cloudflare/workers-oauth-provider. */
      readonly OAUTH_KV: KVNamespace;
      /**
       * Attachments, one object per content, keyed by its SHA-256, and their
       * thumbnails (api/thumbnails.ts).
       */
      readonly ATTACHMENTS: R2Bucket;
      /** Cloudflare Images, which makes the thumbnails (縮圖). */
      readonly IMAGES: ImagesBinding;
      /**
       * The "set up the owner" registration code (`wrangler secret put
       * SETUP_CODE`), from /setup#<code>. Works once, while no owner exists.
       */
      readonly SETUP_CODE?: string;
      /**
       * The "recovery" registration code (`wrangler secret put
       * RECOVERY_CODE`): adds a passkey to the owner's account. Works once;
       * the deploy wizard writes a new one for each recovery.
       */
      readonly RECOVERY_CODE?: string;
      /** Where this deployment runs, for its diagnostic events: production when missing. */
      readonly KUSHI_ENVIRONMENT?: string;
      /** The commit this deployment is of, for its diagnostic events (`wrangler deploy --var`). */
      readonly KUSHI_COMMIT?: string;
      /**
       * Size limits in place of every deployment's (`SIZE_LIMITS`): only the
       * tests set them (vitest.config.ts), so they need not send 100 MB.
       */
      readonly TEST_SIZE_LIMITS?: SizeLimits;
      /**
       * Limits of what MCP's read_file gives in place of `READ_LIMITS`: only
       * the tests set them (vitest.config.ts).
       */
      readonly TEST_READ_LIMITS?: ReadLimits;
    }
    interface GlobalProps {
      mainModule: typeof import("./index.ts");
      durableNamespaces: "VaultObject" | "AccountObject";
    }
  }
}

/** The bindings wrangler.jsonc gives the Worker. */
export type Env = Cloudflare.Env;
