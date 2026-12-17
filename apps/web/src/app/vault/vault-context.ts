import { createContext, useContext } from "react";
import type { Vault } from "@kushi/core/core/vault/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";

/** The open vault. The root route provides it once one is open. */
export const VaultContext = createContext<Vault | undefined>(undefined);

/** The open vault; only for what the root route renders once a vault is open. */
export const useVault = (): Vault =>
  useContext(VaultContext) ?? panic("useVault outside an open vault");
