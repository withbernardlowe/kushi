import { describeVaultContract, type VaultSeed } from "@kushi/core/core/vault/vault-contract.ts";
import { describeCapabilitiesContract } from "@kushi/core/sync/capabilities-contract.ts";
import { createMemoryServerVault } from "@kushi/core/sync/index.ts";
import { kushiServerVault } from "./kushi-server-vault.ts";

const open = async (seed: VaultSeed) =>
  kushiServerVault(
    seed.name,
    createMemoryServerVault({ files: seed.files, folders: seed.folders ?? [] }),
  );

describeVaultContract(async (seed) => (await open(seed)).vault);
describeCapabilitiesContract(open);
