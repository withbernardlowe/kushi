// Kushi servers in memory, for testing the CLI from its commands: each
// server holds vaults (the in-memory sync protocol) and hands out tokens
// that it checks on every request, so a revoked or foreign token fails.
import { err, ok, panic } from "@kushi/core/lib/result/index.ts";
import type { NotePath } from "@kushi/core/core/vault/index.ts";
import {
  createMemoryServerVault,
  type MemoryServerSeed,
  type MemoryServerVault,
} from "@kushi/core/sync/memory-server.ts";
import { API_VERSION, Forbidden, type ServerVault } from "@kushi/core/sync/protocol.ts";
import type { VaultSummary } from "@kushi/core/sync/http-server-vault.ts";
import {
  type Authenticator,
  AuthFailed,
  type OpenServer,
  type ServerClient,
  VaultNameTaken,
} from "./server.ts";

type MemoryServer = {
  readonly vaults: Map<string, { readonly name: string; readonly vault: MemoryServerVault }>;
  apiVersion: number;
};

export type MemoryServers = {
  readonly openServer: OpenServer;
  readonly auth: Authenticator;
  /** Adds a vault to the server at `origin`, giving its ID. */
  readonly addVault: (origin: string, name: string, seed?: MemoryServerSeed) => string;
  /** The vault with `id` on the server at `origin`, unguarded, to look at or change. */
  readonly vault: (origin: string, id: string) => MemoryServerVault;
  /** The vaults on the server at `origin`. */
  readonly vaults: (origin: string) => readonly VaultSummary[];
  /** Whether `origin` still accepts `token`. */
  readonly accepts: (origin: string, token: string) => boolean;
  /** Makes the server at `origin` speak another protocol version. */
  readonly setApiVersion: (origin: string, version: number) => void;
  /** Runs `hook` before each read from any vault, as if something else happened meanwhile. */
  readonly beforeRead: (hook: (path: NotePath) => Promise<void>) => void;
};

export const createMemoryServers = (): MemoryServers => {
  const servers = new Map<string, MemoryServer>();
  /** Valid tokens, and the server each is for. */
  const tokens = new Map<string, string>();
  let issued = 0;
  let readHook: (path: NotePath) => Promise<void> = async () => {};

  const server = (origin: string): MemoryServer => {
    const known = servers.get(origin);
    if (known !== undefined) return known;
    const created: MemoryServer = { vaults: new Map(), apiVersion: API_VERSION };
    servers.set(origin, created);
    return created;
  };

  const addVault = (origin: string, name: string, seed: MemoryServerSeed = { files: {} }) => {
    const vaults = server(origin).vaults;
    const id = `vault-${vaults.size + 1}`;
    vaults.set(id, { name, vault: createMemoryServerVault(seed) });
    return id;
  };

  const summaries = (origin: string): VaultSummary[] =>
    [...server(origin).vaults].map(([id, { name }]) => ({ id, name }));

  /** The vault with every request checked against the token first. */
  const guarded = (origin: string, vault: ServerVault, accessToken: () => Promise<string>) => {
    const allowed = async () => tokens.get(await accessToken()) === origin;
    const forbidden = err(new Forbidden());
    const checked: ServerVault = {
      apiVersion: async () => ((await allowed()) ? vault.apiVersion() : forbidden),
      list: async () => ((await allowed()) ? vault.list() : forbidden),
      changesSince: async (cursor) => ((await allowed()) ? vault.changesSince(cursor) : forbidden),
      subscribe: async (cursor, listener) =>
        (await allowed()) ? vault.subscribe(cursor, listener) : forbidden,
      read: async (path) => {
        if (!(await allowed())) return forbidden;
        await readHook(path);
        return vault.read(path);
      },
      readMany: async (paths) => ((await allowed()) ? vault.readMany(paths) : forbidden),
      write: async (path, content, expected) =>
        (await allowed()) ? vault.write(path, content, expected) : forbidden,
      create: async (path, content) =>
        (await allowed()) ? vault.create(path, content) : forbidden,
      createFolder: async (path) => ((await allowed()) ? vault.createFolder(path) : forbidden),
      deleteFile: async (path, expected) =>
        (await allowed()) ? vault.deleteFile(path, expected) : forbidden,
      deleteFolder: async (path) => ((await allowed()) ? vault.deleteFolder(path) : forbidden),
      move: async (from, to, options) =>
        (await allowed()) ? vault.move(from, to, options) : forbidden,
      search: async (query) => ((await allowed()) ? vault.search(query) : forbidden),
      history: async (path) => ((await allowed()) ? vault.history(path) : forbidden),
      readVersion: async (path, id) =>
        (await allowed()) ? vault.readVersion(path, id) : forbidden,
      restoreVersion: async (path, id, expected) =>
        (await allowed()) ? vault.restoreVersion(path, id, expected) : forbidden,
      trash: async () => ((await allowed()) ? vault.trash() : forbidden),
      restoreTrashed: async (id) => ((await allowed()) ? vault.restoreTrashed(id) : forbidden),
    };
    return checked;
  };

  const openServer: OpenServer = (origin, accessToken): ServerClient => {
    const allowed = async () => tokens.get(await accessToken()) === origin;
    return {
      apiVersion: async () => ok(server(origin).apiVersion),
      listVaults: async () => ((await allowed()) ? ok(summaries(origin)) : err(new Forbidden())),
      createVault: async (name) => {
        if (!(await allowed())) return err(new Forbidden());
        const taken = summaries(origin).some((vault) => vault.name === name);
        return taken ? err(new VaultNameTaken(name)) : ok({ id: addVault(origin, name), name });
      },
      vault: (id) => {
        const found = server(origin).vaults.get(id);
        if (found === undefined) {
          const none = createMemoryServerVault({ files: {} });
          return guarded(origin, { ...none, list: async () => err(new Forbidden()) }, accessToken);
        }
        return guarded(origin, found.vault, accessToken);
      },
    };
  };

  const auth: Authenticator = {
    login: async (origin) => {
      issued += 1;
      const accessToken = `token-${issued}`;
      tokens.set(accessToken, origin);
      return ok({ accessToken, refreshToken: `refresh-${issued}` });
    },
    refresh: async (_origin, current) => ok(current),
    revoke: async (origin, current) => {
      if (tokens.get(current.accessToken) !== origin) return err(new AuthFailed("unknown token"));
      tokens.delete(current.accessToken);
      return ok(undefined);
    },
  };

  return {
    openServer,
    auth,
    addVault,
    vault: (origin, id) => {
      const found = server(origin).vaults.get(id);
      if (found === undefined) return panic(`no vault ${id} on ${origin}`);
      return found.vault;
    },
    vaults: summaries,
    accepts: (origin, token) => tokens.get(token) === origin,
    setApiVersion: (origin, version) => {
      server(origin).apiVersion = version;
    },
    beforeRead: (hook) => {
      readHook = hook;
    },
  };
};
