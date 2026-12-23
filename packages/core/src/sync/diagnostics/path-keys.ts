// A vault's key for path tokens (路徑代號), as a device comes to have it.
import type { OutboxOptions, PathKeyOutcome } from "./outbox.ts";
import type { PathKey } from "./path-token.ts";

type ServerPlace = { readonly server: string; readonly vault: string };

/** Where a device keeps the keys of the vaults on servers. */
export type PathKeyStore = {
  readonly readKey: (place: ServerPlace) => Promise<PathKey | undefined>;
  readonly writeKey: (place: ServerPlace, key: PathKey) => Promise<void>;
};

/** The key `store` keeps; without one, what `ask` gives, kept when that is a key: it never changes. */
export const keptPathKey =
  (store: PathKeyStore, ask: OutboxOptions["pathKey"]): OutboxOptions["pathKey"] =>
  async (server, vault): Promise<PathKeyOutcome> => {
    const kept = await store.readKey({ server, vault });
    if (kept !== undefined) return kept;
    const key = await ask(server, vault);
    if (key !== undefined && key !== "forbidden" && key !== "unsupported") {
      await store.writeKey({ server, vault }, key);
    }
    return key;
  };
