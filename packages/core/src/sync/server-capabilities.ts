// The extended capabilities of a vault on a Kushi server, made from its sync
// protocol: what the server does with every note's text, so the device does
// not need it. More join as the protocol grows (moving folders).
import { err, ok } from "../lib/result/index.ts";
import { ChangedOutside, FileNotFound, VaultAccessFailed } from "../core/vault/index.ts";
import type { Capabilities } from "./capabilities.ts";
import { type ServerVault, VersionConflict } from "./protocol.ts";

/** A protocol error as a vault's: a file missing stays so, a conflict is ChangedOutside. */
const asVaultError = (error: unknown) =>
  error instanceof FileNotFound
    ? error
    : error instanceof VersionConflict
      ? new ChangedOutside(error.path)
      : new VaultAccessFailed(error);

/** The capabilities `server` offers, its errors as a vault's (VaultAccessFailed). */
export const serverCapabilities = (server: ServerVault): Capabilities => ({
  search: async (query) => {
    const found = await server.search(query);
    return found._tag === "Ok" ? ok(found.value) : err(new VaultAccessFailed(found.error));
  },
  history: {
    list: async (path) => {
      const versions = await server.history(path);
      if (versions._tag === "Err") {
        const error = versions.error;
        return err(error instanceof FileNotFound ? error : new VaultAccessFailed(error));
      }
      return ok(versions.value.map(({ id, savedAt }) => ({ id, savedAt })));
    },
    restore: async (path, id, expected) => {
      const restored = await server.restoreVersion(path, id, expected.token);
      if (restored._tag === "Err") return err(asVaultError(restored.error));
      return ok({ token: restored.value.version });
    },
  },
});
