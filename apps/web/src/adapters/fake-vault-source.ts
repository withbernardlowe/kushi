import type { Vault } from "@kushi/core/core/vault/index.ts";
import { ok } from "@kushi/core/lib/result/index.ts";
import type { Capabilities } from "@kushi/core/sync/capabilities.ts";
import type { OpenOutcome, ResumeOutcome, VaultList, VaultSource } from "./vault-source.ts";

/** A folder the fake remembers: its name, and what opening it from the list gives. */
export type FakeFolder = {
  readonly name: string;
  /** Opening it from the list, browser permission and all; denied when there is none. */
  readonly open?: () => ResumeOutcome;
};

/**
 * A vault source that answers as told, for app tests and for `pnpm dev`
 * with `?fake-vault=` (see docs/agents/testing.md). It starts in `start`, a
 * vault ready to read, or on the vault list with `folders`; a browser that
 * cannot open folders has `canOpenFolders: false`. The folder picker gives
 * `pick()`, cancelled when there is none, and a folder it opens joins the
 * list, opening again as the same vault.
 */
export const fakeVaultSource = (options: {
  readonly start?: {
    readonly _tag: "Ready";
    readonly vault: Vault;
    readonly capabilities?: Capabilities;
  };
  readonly folders?: readonly FakeFolder[];
  readonly canOpenFolders?: boolean;
  readonly pick?: () => OpenOutcome;
}): VaultSource => {
  let count = 0;
  const folders: (FakeFolder & { readonly id: string })[] = [];
  const remember = (folder: FakeFolder) => {
    count += 1;
    folders.push({ ...folder, id: `fake-${count}` });
  };
  options.folders?.forEach(remember);
  const list = (): VaultList => ({
    canOpenFolders: options.canOpenFolders ?? true,
    folders: folders.map(({ id, name }) => ({ id, name })),
  });
  return {
    start: async () => options.start ?? { _tag: "List", list: list() },
    list: async () => list(),
    open: async () => {
      const picked = options.pick?.() ?? { _tag: "Cancelled" };
      if (picked._tag === "Opened") {
        const { vault } = picked;
        remember({ name: vault.name, open: () => ({ _tag: "Resumed", vault }) });
      }
      return ok(picked);
    },
    openFolder: async (id) => {
      const index = folders.findIndex((folder) => folder.id === id);
      const opened = folders[index]?.open?.() ?? { _tag: "Denied" };
      if (opened._tag === "Gone") folders.splice(index, 1);
      return opened;
    },
  };
};
