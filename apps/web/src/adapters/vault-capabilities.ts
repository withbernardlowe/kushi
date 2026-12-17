// The extended capabilities of the open vault, for the app to look up by the
// vault it has. The app passes a `Vault` around (vault sources, the vault
// context); an adapter with capabilities registers them here as its vault
// leaves it, so a feature asks `capabilitiesOf(vault)` for what it needs.
import type { Vault } from "@kushi/core/core/vault/index.ts";
import type { Capabilities, VaultAdapter } from "@kushi/core/sync/index.ts";

const registered = new WeakMap<Vault, Capabilities>();

/** The vault of `adapter`, its capabilities remembered for `capabilitiesOf`. */
export const vaultOf = (adapter: VaultAdapter): Vault => {
  registered.set(adapter.vault, adapter.capabilities);
  return adapter.vault;
};

/** The extended capabilities of `vault`: none for a vault no adapter registered. */
export const capabilitiesOf = (vault: Vault): Capabilities => registered.get(vault) ?? {};
