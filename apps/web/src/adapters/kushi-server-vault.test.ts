import { describeVaultContract } from "@kushi/core/core/vault/vault-contract.ts";
import { createMemoryServerVault } from "@kushi/core/sync/index.ts";
import { kushiServerVault } from "./kushi-server-vault.ts";

describeVaultContract(async (seed) =>
  kushiServerVault(
    seed.name,
    createMemoryServerVault({ files: seed.files, folders: seed.folders ?? [] }),
  ),
);
