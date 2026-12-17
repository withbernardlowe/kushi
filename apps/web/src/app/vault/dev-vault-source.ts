import { fakeVaultSource } from "../../adapters/fake-vault-source.ts";
import type { VaultSource } from "../../adapters/vault-source.ts";
import { createSampleVault } from "@kushi/core/core/vault/sample-vault.ts";

/**
 * The vault source `?fake-vault=<state>` asks for under `pnpm dev`, to look
 * at each screen without a real folder: `unsupported`, `empty` (開啟目錄
 * opens the sample vault), `ready` (the sample vault already open), or
 * `needs-permission` (繼續使用 or 開啟其他目錄 opens the sample vault).
 * With `ready`, the sample vault is also `globalThis.kushiDevVault`.
 */
export const devVaultSource = (state: string): VaultSource => {
  const open = () => ({ _tag: "Opened", vault: createSampleVault() }) as const;
  switch (state) {
    case "unsupported":
      return fakeVaultSource({ start: { _tag: "Unsupported" } });
    case "needs-permission":
      return fakeVaultSource({
        start: { _tag: "NeedsPermission", name: createSampleVault().name },
        pick: open,
        resume: () => ({ _tag: "Resumed", vault: createSampleVault() }),
      });
    case "ready": {
      const vault = createSampleVault();
      // For checking by hand (docs/agents/testing.md): the console can change a
      // file outside Kushi (`kushiDevVault.writeOutside`) or make writes fail.
      Object.assign(globalThis, { kushiDevVault: vault });
      return fakeVaultSource({ start: { _tag: "Ready", vault }, pick: open });
    }
    default:
      return fakeVaultSource({ start: { _tag: "NoVault" }, pick: open });
  }
};
