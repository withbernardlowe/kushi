import { panic } from "../lib/result/index.ts";
import { notePath } from "../core/vault/vault-contract.ts";
import { describeLocalFolderContract } from "./local-folder-contract.ts";
import { createMemoryLocalFolder } from "./memory-local-folder.ts";

describeLocalFolderContract(async (seed) => {
  const folder = createMemoryLocalFolder(seed.files);
  for (const path of seed.folders ?? []) {
    const made = await folder.createFolder(notePath(path));
    if (made._tag === "Err") panic(`cannot seed folder ${path}`, made.error);
  }
  return {
    folder,
    stored: async () =>
      Object.fromEntries(
        Object.entries(folder.files()).filter(([path]) => !path.startsWith(".kushi/local/")),
      ),
  };
});
