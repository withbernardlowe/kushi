// Kushi servers in memory, for testing the CLI from its commands: each
// server holds vaults (the in-memory sync protocol) and hands out tokens
// that it checks on every request, so a revoked or foreign token fails
// (Unauthenticated), and a vault it does not hold is Forbidden.
import { err, ok, panic, unreachable } from "@kushi/core/lib/result/index.ts";
import { type NotePath, parseNotePath } from "@kushi/core/core/vault/index.ts";
import {
  createMemoryServerVault,
  type MemoryServerSeed,
  type MemoryServerVault,
} from "@kushi/core/sync/memory-server.ts";
import {
  API_VERSION,
  Forbidden,
  type ServerVault,
  Unauthenticated,
} from "@kushi/core/sync/protocol.ts";
import {
  createMemoryEventBuffer,
  diagnosticId,
  type PathKey,
} from "@kushi/core/sync/diagnostics/index.ts";
import {
  type Fetch,
  HASH_HEADER,
  type HttpInit,
  type VaultSummary,
  VERSION_HEADER,
} from "@kushi/core/sync/http-server-vault.ts";
import type { DiagnosticStore } from "./diagnostic-store.ts";
import {
  type Authenticator,
  type OpenServer,
  type ServerClient,
  RevocationFailed,
  type Tokens,
  VaultNameTaken,
} from "./server.ts";
import {
  createMemoryLocalFolder,
  type MemoryLocalFolder,
} from "@kushi/core/sync/memory-local-folder.ts";
import { CannotHoldName } from "@kushi/core/sync/local-folder.ts";
import { pathProblem } from "./file-names.ts";
import type { OpenFolder } from "./node-folder.ts";
import { type Binding, type CliStore, EMPTY_STATE, type SyncState } from "./store.ts";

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
    const refused = err(new Unauthenticated());
    const checked: ServerVault = {
      apiVersion: async () => ((await allowed()) ? vault.apiVersion() : refused),
      list: async () => ((await allowed()) ? vault.list() : refused),
      changesSince: async (cursor) => ((await allowed()) ? vault.changesSince(cursor) : refused),
      subscribe: async (cursor, listener) =>
        (await allowed()) ? vault.subscribe(cursor, listener) : refused,
      read: async (path) => {
        if (!(await allowed())) return refused;
        await readHook(path);
        return vault.read(path);
      },
      thumbnail: async (path) => ((await allowed()) ? vault.thumbnail(path) : refused),
      readMany: async (paths) => ((await allowed()) ? vault.readMany(paths) : refused),
      write: async (path, content, expected) =>
        (await allowed()) ? vault.write(path, content, expected) : refused,
      create: async (path, content, options) =>
        (await allowed()) ? vault.create(path, content, options) : refused,
      createFolder: async (path) => ((await allowed()) ? vault.createFolder(path) : refused),
      deleteFile: async (path, expected) =>
        (await allowed()) ? vault.deleteFile(path, expected) : refused,
      deleteFolder: async (path) => ((await allowed()) ? vault.deleteFolder(path) : refused),
      move: async (from, to, options) =>
        (await allowed()) ? vault.move(from, to, options) : refused,
      search: async (query) => ((await allowed()) ? vault.search(query) : refused),
      history: async (path) => ((await allowed()) ? vault.history(path) : refused),
      readVersion: async (path, id) => ((await allowed()) ? vault.readVersion(path, id) : refused),
      restoreVersion: async (path, id, expected) =>
        (await allowed()) ? vault.restoreVersion(path, id, expected) : refused,
      trash: async () => ((await allowed()) ? vault.trash() : refused),
      restoreTrashed: async (id) => ((await allowed()) ? vault.restoreTrashed(id) : refused),
      activity: async (query) => ((await allowed()) ? vault.activity(query) : refused),
      report: async (reports) => ((await allowed()) ? vault.report(reports) : refused),
    };
    return checked;
  };

  const openServer: OpenServer = (origin, accessToken): ServerClient => {
    const allowed = async () => tokens.get(await accessToken()) === origin;
    return {
      apiVersion: async () => ok(server(origin).apiVersion),
      listVaults: async () =>
        (await allowed()) ? ok(summaries(origin)) : err(new Unauthenticated()),
      createVault: async (name) => {
        if (!(await allowed())) return err(new Unauthenticated());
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
      if (tokens.get(current.accessToken) !== origin) return err(new RevocationFailed(400));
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

/** The CLI's store in memory, with what tests need to look inside it. */
export type MemoryStore = CliStore & {
  /** The tokens kept for each server. */
  readonly tokens: () => ReadonlyMap<string, Tokens>;
  /** The bindings kept for each folder. */
  readonly bindings: () => ReadonlyMap<string, Binding>;
};

export const createMemoryStore = (): MemoryStore => {
  const tokens = new Map<string, Tokens>();
  const bindings = new Map<string, Binding>();
  const states = new Map<string, SyncState>();
  return {
    tokens: () => tokens,
    bindings: () => bindings,
    saveTokens: async (origin, saved) => {
      tokens.set(origin, saved);
      return ok(undefined);
    },
    loadTokens: async (origin) => ok(tokens.get(origin)),
    deleteTokens: async (origin) => {
      tokens.delete(origin);
      return ok(undefined);
    },
    saveBinding: async (folder, binding) => {
      bindings.set(folder, binding);
      return ok(undefined);
    },
    loadBinding: async (folder) => ok(bindings.get(folder)),
    saveState: async (folder, state) => {
      states.set(folder, state);
      return ok(undefined);
    },
    loadState: async (folder) => ok(states.get(folder) ?? EMPTY_STATE),
  };
};

/**
 * Local folders in memory by path, opened as the CLI opens folders. A folder
 * opened with a platform refuses the names that platform cannot hold, as a
 * folder on disk would.
 */
export const createMemoryFolders = () => {
  const folders = new Map<string, MemoryLocalFolder>();
  /** The folder at `root`, made empty when first asked for. */
  const at = (root: string, caseSensitive = true): MemoryLocalFolder => {
    const known = folders.get(root);
    if (known !== undefined) return known;
    const made = createMemoryLocalFolder({}, { caseSensitive });
    folders.set(root, made);
    return made;
  };
  /** What the CLI did to each folder: writes, deletes and renames, in order. */
  const logs = new Map<string, string[]>();
  const openFolder: OpenFolder = async (root, { platform, caseSensitive }) => {
    const folder = at(root, caseSensitive ?? true);
    const log = logs.get(root) ?? [];
    logs.set(root, log);
    const refuse = (path: NotePath) => {
      const problem = pathProblem(path, platform);
      return problem === undefined ? undefined : err(new CannotHoldName(path, problem));
    };
    return ok({
      ...folder,
      write: async (path, content, expected) => {
        log.push(`write ${path}`);
        return refuse(path) ?? folder.write(path, content, expected);
      },
      deleteFile: async (path, expected) => {
        log.push(`delete ${path}`);
        return folder.deleteFile(path, expected);
      },
      rename: async (from, to, expected) => {
        log.push(`rename ${from}→${to}`);
        return refuse(to) ?? folder.rename(from, to, expected);
      },
      createFolder: async (path) => refuse(path) ?? folder.createFolder(path),
    });
  };
  /** What the CLI did to the folder at `root` since the last call, and forgets it. */
  const changes = (root: string): string[] => logs.get(root)?.splice(0) ?? [];
  return { at, openFolder, changes };
};

/** What the CLI keeps for its Diagnostic Log, in memory. */
export const createMemoryDiagnosticStore = (now: () => number): DiagnosticStore => {
  const keys = new Map<string, PathKey>();
  const nameOf = ({ server, vault }: Binding) => `${server} ${vault}`;
  const device = diagnosticId("this-computer") ?? panic("an ID");
  return {
    events: createMemoryEventBuffer({ now }),
    inVault: async () => false,
    exclusively: (run) => run(),
    device: async () => device,
    readKey: async (place) => keys.get(nameOf(place)),
    writeKey: async (place, key) => {
      keys.set(nameOf(place), key);
    },
  };
};

/**
 * A server over HTTP that holds the vault `vault` under the ID `vault-1`: as
 * much of the API as a sync asks for, and the Diagnostic Log.
 */
export const createHttpServer = (vault: ServerVault) => {
  const requests: { readonly method: string; readonly url: string; readonly init: HttpInit }[] = [];
  const batches: unknown[] = [];
  const how: {
    /** How it answers what is of the Diagnostic Log, for a test to change. */
    diagnostics: DiagnosticsAnswer;
    /** The HTTP status it fails every upload with. */
    uploadsFail: number | undefined;
  } = { diagnostics: "takes", uploadsFail: undefined };
  const server = {
    ...how,
    /** Every request it got. */
    requests,
    /** The bodies of the batches of events it took. */
    batches,
  };
  const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => ({
    status,
    headers: { get: (name: string) => headers[name] ?? null },
    arrayBuffer: async () =>
      body instanceof Uint8Array ? new Uint8Array(body).buffer : new ArrayBuffer(0),
    json: async () => body,
  });
  const failed = (error: { readonly _tag: string }) =>
    error._tag === "FileNotFound" ? answer(404, { error: "file_not_found" }) : answer(500, {});

  const ofDiagnostics = (name: string, init: HttpInit) => {
    switch (server.diagnostics) {
      case "old":
        return answer(404, { error: "no_such_route" });
      case "down":
        return Promise.reject(new Error(`no route to ${name}`));
      case "silent":
        return new Promise<never>(() => undefined);
      case "takes":
        if (name === "path-key") return answer(200, { key: "ab".repeat(32) });
        batches.push(JSON.parse(String(init.body)));
        return answer(204, undefined);
      default:
        return unreachable(server.diagnostics);
    }
  };

  const fetch: Fetch = async (raw, init) => {
    const url = new URL(raw);
    requests.push({ method: init.method, url: raw, init });
    if (url.pathname === "/.well-known/kushi") return answer(200, { apiVersion: API_VERSION });
    const name = /^\/api\/vaults\/vault-1\/([^/]+)$/.exec(url.pathname)?.[1] ?? "";
    if (name === "path-key" || name === "diagnostics") return ofDiagnostics(name, init);
    const parsed = parseNotePath(url.searchParams.get("path") ?? "-");
    const path = parsed._tag === "Ok" ? parsed.value : panic(`a path in ${raw}`);
    switch (`${init.method} ${name}`) {
      case "GET list": {
        const listing = await vault.list();
        return listing._tag === "Ok" ? answer(200, listing.value) : failed(listing.error);
      }
      case "GET files": {
        const read = await vault.read(path);
        if (read._tag === "Err") return failed(read.error);
        const { content, version, hash } = read.value;
        return answer(200, content, { [VERSION_HEADER]: version, [HASH_HEADER]: hash });
      }
      case "PUT files": {
        if (server.uploadsFail !== undefined) return answer(server.uploadsFail, {});
        const content = init.body instanceof Uint8Array ? init.body : panic("bytes to upload");
        const expected = init.headers["If-Match"];
        const written =
          expected === undefined
            ? await vault.create(path, content)
            : await vault.write(path, content, expected);
        return written._tag === "Ok" ? answer(200, written.value) : failed(written.error);
      }
      case "PUT folders":
        await vault.createFolder(path);
        return answer(201, undefined);
      case "POST reports":
        return answer(204, undefined);
      default:
        return answer(404, { error: "no_such_route" });
    }
  };
  return Object.assign(server, { fetch });
};

/** `takes`: a server of now; `old`: from before it; `down`: not reached; `silent`: never answers. */
type DiagnosticsAnswer = "takes" | "old" | "down" | "silent";
