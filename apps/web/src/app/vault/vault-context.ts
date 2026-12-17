import { createContext, useContext } from "react";
import type { Vault } from "@kushi/core/core/vault/index.ts";
import type { Capabilities } from "@kushi/core/sync/capabilities.ts";
import { panic } from "@kushi/core/lib/result/index.ts";

/** The open vault. The root route provides it once one is open. */
export const VaultContext = createContext<Vault | undefined>(undefined);

/** The open vault; only for what the root route renders once a vault is open. */
export const useVault = (): Vault =>
  useContext(VaultContext) ?? panic("useVault outside an open vault");

/** The open vault's extended capabilities (擴充能力); none for a local folder. */
export const CapabilitiesContext = createContext<Capabilities>({});

/** What the open vault's adapter can do beyond the minimum: a feature asks for a capability by name. */
export const useCapabilities = (): Capabilities => useContext(CapabilitiesContext);
