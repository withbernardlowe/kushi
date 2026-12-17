// The extended capabilities of a vault on a Kushi server, made from its sync
// protocol: what the server does with every note's text, so the device does
// not need it. More join as the protocol grows (moving folders, history).
import { err, ok } from "../lib/result/index.ts";
import { VaultAccessFailed } from "../core/vault/index.ts";
import type { Capabilities } from "./capabilities.ts";
import type { ServerVault } from "./protocol.ts";

/** The capabilities `server` offers, its errors as a vault's (VaultAccessFailed). */
export const serverCapabilities = (server: ServerVault): Capabilities => ({
  search: async (query) => {
    const found = await server.search(query);
    return found._tag === "Ok" ? ok(found.value) : err(new VaultAccessFailed(found.error));
  },
});
