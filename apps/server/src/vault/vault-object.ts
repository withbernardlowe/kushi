import { DurableObject } from "cloudflare:workers";
import { migrate, VAULT_MIGRATIONS } from "./migrations.ts";

/** One vault: its files, history, and change log, in the object's SQLite. */
export class VaultObject extends DurableObject {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    // Nothing reaches the object before its schema is current. If a
    // migration throws, the object resets and the next request tries again.
    void ctx.blockConcurrencyWhile(async () => migrate(ctx.storage, VAULT_MIGRATIONS));
  }
}
