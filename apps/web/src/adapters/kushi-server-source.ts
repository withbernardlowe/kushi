// Remote mode on a Kushi server: signing in with OAuth 2.1 and PKCE, the app
// identified by its client ID metadata document, then opening a vault on the
// server through the Kushi server adapter. An app on the server's own origin
// and one on another origin sign in the same way (ADR 0012).
import {
  type AsyncResult,
  err,
  fromPromise,
  match,
  ok,
  type Result,
  tryCatch,
  unreachable,
} from "@kushi/core/lib/result/index.ts";
import {
  API_VERSION_HEADER,
  createHttpServerVault,
  standardSockets,
  type Fetch,
  type HttpResponse,
  type VaultSummary,
} from "@kushi/core/sync/http-server-vault.ts";
import {
  API_VERSION,
  checkApiVersion,
  type ServerVault,
  type VaultAdapter,
} from "@kushi/core/sync/index.ts";
import { kushiServerAdapter } from "./kushi-server-vault.ts";
import { indexedDbCache, type LocalCache } from "./local-cache.ts";
import { offlineAccessSetting, readOfflineAccess, writeOfflineAccess } from "./offline-access.ts";
import type { DirectoryPicker } from "./local-vault-source.ts";
import { localCopyAdapter } from "./local-copy.ts";
import {
  pickLocalCopyFolder,
  removeLocalState,
  surveyFolder,
  writeBinding,
  writeDefaultIgnore,
} from "./local-copy-folder.ts";
import {
  indexedDbLocalCopyMemory,
  type LocalCopyMemory,
  readLocalCopyRecord,
  writeLocalCopyRecord,
} from "./local-copy-memory.ts";
import type {
  BrowserOfflineAccess,
  RemoteStatus,
  SyncedAdapter,
  SyncToFolderOutcome,
} from "./remote-vault.ts";
import { StopSyncFailed, SyncToFolderFailed } from "./remote-vault.ts";
import {
  ServerRequestFailed,
  type ServerSignIn,
  type ServerTrouble,
  type ServerVaults,
  SignInFailed,
  type VaultList,
  type VaultSource,
  type VaultStart,
} from "./vault-source.ts";
import { isRecord } from "@kushi/core/lib/record/index.ts";

/** Where the app's client ID metadata document is, on the app's origin (the server's oauth/clients.ts serves it). */
export const APP_CLIENT_PATH = "/oauth/clients/app.json";
/** Where the server sends the browser back with the authorization code: a path of the app. */
export const OAUTH_CALLBACK_PATH = "/oauth-callback";

/** Settings kept across visits; reading or writing one never fails. */
export type SettingStore = {
  readonly read: (key: string) => string | undefined;
  readonly write: (key: string, value: string | undefined) => void;
};

/** Opens a vault on a server over the protocol. */
export type OpenServerVault = (options: {
  readonly server: string;
  readonly vault: string;
  readonly accessToken: () => Promise<string>;
}) => ServerVault;

export type KushiServerOptions = {
  /** The origin this app is served from: its client ID and redirect URI are there. */
  readonly appOrigin: string;
  readonly fetch: Fetch;
  readonly settings: SettingStore;
  /** Leaves the app for `url`, the server's sign-in page. */
  readonly redirect: (url: string) => void;
  /** The query the page was opened with at OAUTH_CALLBACK_PATH, coming back from signing in. */
  readonly callback?: string | undefined;
  /** A vault on the server; by default over HTTP, tests pass the in-memory server. */
  readonly openVault?: OpenServerVault;
  /** The time now, in milliseconds. */
  readonly now?: () => number;
  /** Waits before connecting again after the live connection dropped; by default longer each time. */
  readonly reconnectWait?: (attempt: number) => Promise<void>;
  /** Runs a token refresh alone; by default under a Web Lock shared by every tab. */
  readonly exclusively?: <T>(refresh: () => Promise<T>) => Promise<T>;
  /** The IndexedDB database of the local cache (本機快取); tests give each device its own. */
  readonly cache?: string;
  /**
   * Picks a folder on this computer to sync a vault to (同步到電腦上的目錄);
   * without one, or where the browser has no picker, it is not offered.
   */
  readonly picker?: DirectoryPicker;
  /** Where the folder each vault syncs to is remembered; IndexedDB by default. */
  readonly localCopies?: LocalCopyMemory;
  /** How long after a change made in Kushi a Local Copy syncs (ms); tests give 0. */
  readonly syncDelay?: number;
  /** How often a Local Copy looks at its folder for changes made outside Kushi (ms). */
  readonly lookEvery?: number;
};

const CONNECTION_KEY = "kushi-server";
/** The vault opened last, a folder on this computer or a vault on the server. */
const LAST_VAULT_KEY = "kushi-last-vault";
const SIGN_IN_KEY = "kushi-server-sign-in";
const CACHE_DATABASE = "kushi-cache";
/** A token this close to expiring is refreshed before it is used. */
const EXPIRY_MARGIN_MS = 60_000;

type Tokens = { readonly access: string; readonly refresh: string; readonly expiresAt: number };
type Connection = {
  readonly server: string;
  readonly tokenEndpoint: string;
  readonly tokens: Tokens;
  /**
   * The vault opened last, as an older Kushi kept it with the sign-in;
   * now kept on its own (LastVault), and read only where that is not set.
   */
  readonly vault?: VaultSummary;
};
/**
 * The vault opened last: a folder on this computer (which one, local mode
 * remembers) or a vault on the server signed in to.
 */
type LastVault =
  | { readonly kind: "local" }
  | { readonly kind: "server"; readonly vault: VaultSummary };
type PendingSignIn = {
  readonly server: string;
  readonly tokenEndpoint: string;
  readonly verifier: string;
  readonly state: string;
};

// Parsing what storage and the server give ----------------------------------

const stringAt = (record: Record<string, unknown>, key: string): string | undefined => {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
};

/** JSON.parse threw: the text is not JSON. */
class NotJson {
  readonly _tag = "NotJson";
  constructor(readonly cause: unknown) {}
}

/** `text` parsed as JSON; undefined when there is none or it is not JSON. */
const parseJson = (text: string | undefined): unknown =>
  text === undefined
    ? undefined
    : match(
        tryCatch(
          (): unknown => JSON.parse(text),
          (cause) => new NotJson(cause),
        ),
        { Ok: ({ value }) => value, Err: () => undefined },
      );

const parseVaultSummary = (value: unknown): VaultSummary | undefined => {
  if (!isRecord(value)) return undefined;
  const id = stringAt(value, "id");
  const name = stringAt(value, "name");
  return id === undefined || name === undefined ? undefined : { id, name };
};

const parseTokens = (value: unknown): Tokens | undefined => {
  if (!isRecord(value)) return undefined;
  const access = stringAt(value, "access");
  const refresh = stringAt(value, "refresh");
  const expiresAt = value["expiresAt"];
  if (access === undefined || refresh === undefined || typeof expiresAt !== "number") {
    return undefined;
  }
  return { access, refresh, expiresAt };
};

const parseConnection = (value: unknown): Connection | undefined => {
  if (!isRecord(value)) return undefined;
  const server = stringAt(value, "server");
  const tokenEndpoint = stringAt(value, "tokenEndpoint");
  const tokens = parseTokens(value["tokens"]);
  if (server === undefined || tokenEndpoint === undefined || tokens === undefined) {
    return undefined;
  }
  const vault = parseVaultSummary(value["vault"]);
  return { server, tokenEndpoint, tokens, ...(vault === undefined ? {} : { vault }) };
};

const parseLastVault = (value: unknown): LastVault | undefined => {
  if (!isRecord(value)) return undefined;
  if (value["kind"] === "local") return { kind: "local" };
  const vault = parseVaultSummary(value["vault"]);
  return value["kind"] === "server" && vault !== undefined ? { kind: "server", vault } : undefined;
};

const parsePending = (value: unknown): PendingSignIn | undefined => {
  if (!isRecord(value)) return undefined;
  const server = stringAt(value, "server");
  const tokenEndpoint = stringAt(value, "tokenEndpoint");
  const verifier = stringAt(value, "verifier");
  const state = stringAt(value, "state");
  if (
    server === undefined ||
    tokenEndpoint === undefined ||
    verifier === undefined ||
    state === undefined
  ) {
    return undefined;
  }
  return { server, tokenEndpoint, verifier, state };
};

/** What the token endpoint answers, as tokens that expire `expires_in` seconds from `now`. */
const parseTokenResponse = (value: unknown, now: number): Tokens | undefined => {
  if (!isRecord(value)) return undefined;
  const access = stringAt(value, "access_token");
  const refresh = stringAt(value, "refresh_token");
  const expiresIn = value["expires_in"];
  if (access === undefined || refresh === undefined) return undefined;
  return {
    access,
    refresh,
    expiresAt: now + (typeof expiresIn === "number" ? expiresIn : 3600) * 1000,
  };
};

// PKCE ----------------------------------------------------------------------

const base64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

const randomString = (): string => base64Url(crypto.getRandomValues(new Uint8Array(32)));

/** The S256 code challenge of `verifier` (RFC 7636). */
const challengeOf = async (verifier: string): Promise<string> =>
  base64Url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );

// The server ----------------------------------------------------------------

/** The request failed, or the answer was not what the server should say. */
class BadAnswer {
  readonly _tag = "BadAnswer";
  constructor(readonly cause: unknown) {}
}

/** The server answered a request with an error status. */
class Refused {
  readonly _tag = "Refused";
  constructor(readonly status: number) {}
}

/** `address` as a server's origin: `kushi.example.com` is taken as https. */
const originOf = (address: string): string | undefined => {
  const trimmed = address.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  if (!URL.canParse(withScheme)) return undefined;
  const url = new URL(withScheme);
  return url.protocol === "https:" || url.protocol === "http:" ? url.origin : undefined;
};

/**
 * A Kushi server, spoken to with `fetch`: its version, its authorization
 * server's endpoints, its token endpoint and its list of vaults.
 */
const serverAt = (server: string, fetch: Fetch) => {
  const send = async (
    url: string,
    init: Parameters<Fetch>[1],
  ): AsyncResult<HttpResponse, BadAnswer> =>
    fromPromise(
      () => fetch(url, init),
      (cause) => new BadAnswer(cause),
    );

  const json = async (response: HttpResponse): AsyncResult<unknown, BadAnswer> =>
    fromPromise(
      () => response.json(),
      (cause) => new BadAnswer(cause),
    );

  /** The body of a successful response to `url`, parsed by `parse`. */
  const answer = async <T>(
    url: string,
    init: Parameters<Fetch>[1],
    parse: (value: unknown) => T | undefined,
  ): AsyncResult<T, BadAnswer | Refused> => {
    const response = await send(url, init);
    if (response._tag === "Err") return response;
    if (response.value.status < 200 || response.value.status >= 300) {
      return err(new Refused(response.value.status));
    }
    const body = await json(response.value);
    if (body._tag === "Err") return body;
    const parsed = parse(body.value);
    return parsed === undefined ? err(new BadAnswer(body.value)) : ok(parsed);
  };

  return {
    /** Whether this app can talk to the server: the trouble when it cannot. */
    compatibility: async (): Promise<ServerTrouble | undefined> => {
      const version = await answer(
        `${server}/.well-known/kushi`,
        { method: "GET", headers: {} },
        (value) =>
          isRecord(value) && typeof value["apiVersion"] === "number"
            ? value["apiVersion"]
            : undefined,
      );
      if (version._tag === "Err") return "unreachable";
      return match(checkApiVersion(version.value), {
        Ok: () => undefined,
        Err: ({ error }) => (error.server < error.client ? "outdatedServer" : "outdatedApp"),
      });
    },
    /** The authorization server's endpoints (RFC 8414). */
    endpoints: () =>
      answer(
        `${server}/.well-known/oauth-authorization-server`,
        { method: "GET", headers: {} },
        (value) => {
          if (!isRecord(value)) return undefined;
          const authorize = stringAt(value, "authorization_endpoint");
          const token = stringAt(value, "token_endpoint");
          return authorize === undefined || token === undefined ? undefined : { authorize, token };
        },
      ),
    /** Asks the token endpoint for tokens with the form `fields`. */
    tokens: (tokenEndpoint: string, fields: Record<string, string>, now: number) =>
      answer(
        tokenEndpoint,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams(fields).toString(),
        },
        (value) => parseTokenResponse(value, now),
      ),
    /** The vaults the token may reach. */
    vaults: (token: string) =>
      answer(
        `${server}/api/vaults`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${token}`, [API_VERSION_HEADER]: String(API_VERSION) },
        },
        (value) => {
          if (!isRecord(value) || !Array.isArray(value["vaults"])) return undefined;
          const vaults = value["vaults"].map(parseVaultSummary);
          return vaults.every((vault) => vault !== undefined) ? vaults : undefined;
        },
      ),
    /** Creates a vault named `name`. */
    createVault: (token: string, name: string) =>
      answer(
        `${server}/api/vaults`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            [API_VERSION_HEADER]: String(API_VERSION),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ name }),
        },
        parseVaultSummary,
      ),
  };
};

// The source ----------------------------------------------------------------

/** Whether this app may read and write `folder` now; a handle with no permission API may. */
const permissionOf = async (folder: FileSystemDirectoryHandle): Promise<PermissionState> => {
  const asked = await fromPromise(
    async () => (await folder.queryPermission?.({ mode: "readwrite" })) ?? "granted",
    (cause) => cause,
  );
  return asked._tag === "Ok" ? asked.value : "denied";
};

/** Asks the person for permission to read and write `folder` again; needs a user gesture. */
const askPermission = async (folder: FileSystemDirectoryHandle): Promise<PermissionState> => {
  const asked = await fromPromise(
    async () => (await folder.requestPermission?.({ mode: "readwrite" })) ?? "granted",
    (cause) => cause,
  );
  return asked._tag === "Ok" ? asked.value : "denied";
};

/** Waits until nothing made on `remote` waits to be sent: all of it is on the server. */
const allSent = (remote: RemoteStatus): Promise<void> =>
  new Promise((resolve) => {
    const check = () => {
      if (remote.pending() > 0) return;
      unsubscribe();
      resolve();
    };
    const unsubscribe = remote.subscribe(check);
    check();
  });

/**
 * `local` with remote mode on a Kushi server added: `start` comes back to
 * the server signed in to last time, or finishes a sign-in the page came
 * back from, and goes to `local` otherwise.
 */
export const withKushiServer = (local: VaultSource, options: KushiServerOptions): VaultSource => {
  const now = options.now ?? Date.now;
  const clientId = `${options.appOrigin}${APP_CLIENT_PATH}`;
  const redirectUri = `${options.appOrigin}${OAUTH_CALLBACK_PATH}`;
  const openVault: OpenServerVault =
    options.openVault ??
    ((vault) =>
      createHttpServerVault({
        ...vault,
        fetch: options.fetch,
        openSocket: standardSockets(WebSocket),
      }));

  const loadConnection = () => parseConnection(parseJson(options.settings.read(CONNECTION_KEY)));
  const saveConnection = (connection: Connection | undefined) =>
    options.settings.write(
      CONNECTION_KEY,
      connection === undefined ? undefined : JSON.stringify(connection),
    );
  const loadLast = () => parseLastVault(parseJson(options.settings.read(LAST_VAULT_KEY)));
  const saveLast = (last: LastVault | undefined) =>
    options.settings.write(LAST_VAULT_KEY, last === undefined ? undefined : JSON.stringify(last));

  /**
   * Runs `refresh` holding a lock every tab of this app shares, so a refresh
   * token is never sent twice: the server takes a refresh token used again
   * as stolen and revokes the whole grant.
   */
  const exclusively =
    options.exclusively ??
    (<T>(refresh: () => Promise<T>): Promise<T> =>
      navigator.locks.request("kushi-server-token", refresh));

  /**
   * The access token of the connection, refreshed first when it is about to
   * expire. A refresh that fails gives the old token, which the server then
   * refuses: the request fails as any refused request does.
   */
  const accessToken = async (): Promise<string> => {
    const fresh = (connection: Connection | undefined) =>
      connection === undefined || connection.tokens.expiresAt - EXPIRY_MARGIN_MS > now();
    const known = loadConnection();
    if (fresh(known)) return known?.tokens.access ?? "";
    return exclusively(async () => {
      // Another tab, or another request here, may have refreshed it meanwhile.
      const connection = loadConnection();
      if (connection === undefined || fresh(connection)) return connection?.tokens.access ?? "";
      const refreshed = await serverAt(connection.server, options.fetch).tokens(
        connection.tokenEndpoint,
        {
          grant_type: "refresh_token",
          refresh_token: connection.tokens.refresh,
          client_id: clientId,
          resource: connection.server,
        },
        now(),
      );
      if (refreshed._tag === "Err") return connection.tokens.access;
      saveConnection({ ...connection, tokens: refreshed.value });
      return refreshed.value.access;
    });
  };

  const cacheOf = (server: string, vault: VaultSummary): LocalCache =>
    indexedDbCache(options.cache ?? CACHE_DATABASE, `${server} ${vault.id}`);

  const localCopies = options.localCopies ?? indexedDbLocalCopyMemory();
  const showDirectoryPicker = options.picker?.showDirectoryPicker;

  /**
   * Forgets that `vault` on `server` syncs to a folder, and keeps `access`
   * from now on: the vault opens from the server again.
   */
  const forgetFolder = async (
    server: string,
    vault: VaultSummary,
    access: BrowserOfflineAccess,
  ) => {
    // Not forgetting the handle only leaves it unused: the setting no longer says folder.
    await localCopies.forget(server, vault.id);
    writeLocalCopyRecord(options.settings, server, vault.id, undefined);
    offlineAccessSetting(options.settings, server, vault.id).write(access);
  };

  /** `vault` on `server` synced to `folder`, a folder this app may read and write. */
  const localCopyOn = (
    server: string,
    vault: VaultSummary,
    folder: FileSystemDirectoryHandle,
    uploading = false,
  ): SyncedAdapter =>
    localCopyAdapter({
      ...(uploading ? { uploading } : {}),
      stopSync: async (access) => {
        const removed = await removeLocalState(folder);
        if (removed._tag === "Err") return err(new StopSyncFailed(removed.error));
        await forgetFolder(server, vault, access);
        return ok(vaultOn(server, vault));
      },
      name: vault.name,
      vaultId: vault.id,
      folder,
      server: openVault({ server, vault: vault.id, accessToken }),
      origin: server,
      offlineAccess: offlineAccessSetting(options.settings, server, vault.id),
      synced: (at) =>
        writeLocalCopyRecord(options.settings, server, vault.id, {
          folder: folder.name,
          syncedAt: at,
        }),
      ...(options.syncDelay === undefined ? {} : { syncDelay: options.syncDelay }),
      ...(options.lookEvery === undefined ? {} : { lookEvery: options.lookEvery }),
    });

  /** Syncs `vault` to `folder`, bound to it, on this device from now on. */
  const startLocalCopy = async (
    server: string,
    vault: VaultSummary,
    folder: FileSystemDirectoryHandle,
    uploading = false,
  ): Promise<SyncedAdapter> => {
    // Not remembering only costs picking it again next time: the folder still syncs now.
    await localCopies.remember(server, vault.id, folder);
    offlineAccessSetting(options.settings, server, vault.id).write("folder");
    writeLocalCopyRecord(options.settings, server, vault.id, {
      folder: folder.name,
      syncedAt: readLocalCopyRecord(options.settings, server, vault.id)?.syncedAt,
    });
    return localCopyOn(server, vault, folder, uploading);
  };

  /**
   * `folder`, holding files, offered for upload when `vault` holds none;
   * refused as NotEmpty when it does. Nothing is written until `upload`.
   */
  const offerUpload = async (
    server: string,
    vault: VaultSummary,
    folder: FileSystemDirectoryHandle,
  ): AsyncResult<SyncToFolderOutcome, SyncToFolderFailed> => {
    const listing = await openVault({ server, vault: vault.id, accessToken }).list();
    if (listing._tag === "Err") return err(new SyncToFolderFailed(listing.error));
    if (listing.value.entries.some((entry) => entry.kind === "file")) {
      return ok({ _tag: "NotEmpty", folder: folder.name });
    }
    const survey = await surveyFolder(folder);
    if (survey._tag === "Err") return err(new SyncToFolderFailed(survey.error));
    return ok({
      _tag: "UploadExisting",
      survey: { folder: folder.name, ...survey.value },
      upload: async () => {
        const rules = await writeDefaultIgnore(folder);
        if (rules._tag === "Err") return err(new SyncToFolderFailed(rules.error));
        const bound = await writeBinding(folder, { server, vault: vault.id });
        if (bound._tag === "Err") return err(new SyncToFolderFailed(bound.error));
        return ok(await startLocalCopy(server, vault, folder, true));
      },
    });
  };

  /**
   * Asks for a folder and syncs `vault` to it: an empty one, or one already
   * bound to this vault (by `kushi init`, or by this app before). One holding
   * files is offered for upload when the vault is empty.
   */
  const syncToFolder =
    (server: string, vault: VaultSummary) =>
    async (): AsyncResult<SyncToFolderOutcome, SyncToFolderFailed> => {
      if (showDirectoryPicker === undefined) return ok({ _tag: "Cancelled" });
      const picked = await pickLocalCopyFolder(showDirectoryPicker, {
        server,
        vault: vault.id,
      });
      if (picked._tag === "Err") return err(new SyncToFolderFailed(picked.error));
      const outcome = picked.value;
      if (outcome._tag === "HasFiles") return offerUpload(server, vault, outcome.folder);
      if (outcome._tag !== "Ready") return ok(outcome);
      return ok({ _tag: "Synced", adapter: await startLocalCopy(server, vault, outcome.folder) });
    };

  const vaultOn = (server: string, vault: VaultSummary): SyncedAdapter =>
    kushiServerAdapter(vault.name, openVault({ server, vault: vault.id, accessToken }), {
      cache: cacheOf(server, vault),
      server,
      offlineAccess: offlineAccessSetting(options.settings, server, vault.id),
      ...(options.reconnectWait === undefined ? {} : { reconnectWait: options.reconnectWait }),
      ...(showDirectoryPicker === undefined ? {} : { syncToFolder: syncToFolder(server, vault) }),
    });

  /**
   * `vault` on `server`, synced to `folder`, opened from the server while the
   * browser asks for permission to the folder again (同步暫停：需要許可).
   * Once it is given, and what was changed meanwhile is on the server, the
   * vault is read and written in the folder, which the sync brings it into.
   */
  const waitingForPermission = (
    server: string,
    vault: VaultSummary,
    folder: FileSystemDirectoryHandle,
  ): SyncedAdapter => {
    const adapter = vaultOn(server, vault);
    const remote = adapter.vault.remote;
    let waiting = true;
    const listeners = new Set<() => void>();
    const stopWaiting = () => {
      waiting = false;
      for (const listener of listeners) listener();
    };
    return {
      ...adapter,
      vault: {
        ...adapter.vault,
        remote: {
          ...remote,
          localFolder: folder.name,
          needsPermission: () => waiting,
          allowFolder: async () => {
            if ((await askPermission(folder)) !== "granted") return undefined;
            stopWaiting();
            await allSent(remote);
            return localCopyOn(server, vault, folder);
          },
          // Without permission `.kushi/local/` stays; the folder is no longer used.
          stopSync: async (access) => {
            await forgetFolder(server, vault, access);
            remote.setOfflineAccess(access);
            stopWaiting();
            return ok(adapter);
          },
          subscribe: (listener) => {
            listeners.add(listener);
            const unsubscribe = remote.subscribe(listener);
            return () => {
              listeners.delete(listener);
              unsubscribe();
            };
          },
        },
      },
    };
  };

  /**
   * `vault` on `server` as this device keeps it: from its folder on this
   * computer when it syncs to one this app may still use, else from the
   * server. A folder that needs permission again opens from the server until
   * it is given.
   */
  const openOn = async (server: string, vault: VaultSummary): Promise<VaultAdapter> => {
    if (readOfflineAccess(options.settings, server, vault.id) !== "folder") {
      return vaultOn(server, vault);
    }
    const recalled = await localCopies.recall(server, vault.id);
    const folder = recalled._tag === "Ok" ? recalled.value : undefined;
    if (folder === undefined) return vaultOn(server, vault);
    const permission = await permissionOf(folder);
    switch (permission) {
      case "granted":
        return localCopyOn(server, vault, folder);
      case "prompt":
        return waitingForPermission(server, vault, folder);
      case "denied":
        return vaultOn(server, vault);
      default:
        return unreachable(permission);
    }
  };

  /**
   * Exchanges the code the server sent back for tokens, and keeps them;
   * the server, with why it cannot be used, when that failed.
   */
  const finishSignIn = async (query: string): Promise<ServerVaults | undefined> => {
    const pending = parsePending(parseJson(options.settings.read(SIGN_IN_KEY)));
    options.settings.write(SIGN_IN_KEY, undefined);
    const params = new URLSearchParams(query);
    const code = params.get("code");
    // Not a sign-in this app started: as if the page opened anywhere else.
    if (pending === undefined || params.get("state") !== pending.state) return undefined;
    const signedOut = { _tag: "Trouble", server: pending.server, trouble: "signedOut" } as const;
    if (code === null) return signedOut;
    const tokens = await serverAt(pending.server, options.fetch).tokens(
      pending.tokenEndpoint,
      {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: pending.verifier,
        resource: pending.server,
      },
      now(),
    );
    if (tokens._tag === "Err") return signedOut;
    saveConnection({
      server: pending.server,
      tokenEndpoint: pending.tokenEndpoint,
      tokens: tokens.value,
    });
    // Just signed in: the next start goes to the server, not the folder opened last.
    saveLast(undefined);
    return undefined;
  };

  /** The Local Copy of `vault` on `server`, for its row; nothing when it syncs to no folder. */
  const localCopyOf = (server: string, vault: string) => {
    if (readOfflineAccess(options.settings, server, vault) !== "folder") return {};
    const record = readLocalCopyRecord(options.settings, server, vault);
    return record === undefined ? {} : { localCopy: record };
  };

  /** The vaults on the server signed in to, or why it cannot be used now. */
  const askServer = async (connection: Connection): Promise<ServerVaults> => {
    const server = connection.server;
    const trouble = await serverAt(server, options.fetch).compatibility();
    if (trouble !== undefined) return { _tag: "Trouble", server, trouble };
    // Listing the vaults also finds out whether the server still accepts this sign-in.
    const vaults = await serverAt(server, options.fetch).vaults(await accessToken());
    if (vaults._tag === "Err") {
      const signedOut = vaults.error._tag === "Refused" && vaults.error.status === 401;
      return { _tag: "Trouble", server, trouble: signedOut ? "signedOut" : "unreachable" };
    }
    return {
      _tag: "SignedIn",
      server,
      vaults: vaults.value.map((vault) => ({
        ...vault,
        offlineAccess: readOfflineAccess(options.settings, server, vault.id),
        ...localCopyOf(server, vault.id),
      })),
    };
  };

  /** Opens `vault` on the server, remembering it as the vault opened last. */
  const openOnServer = (server: string, vault: VaultSummary): Promise<VaultAdapter> => {
    saveLast({ kind: "server", vault: { id: vault.id, name: vault.name } });
    return openOn(server, vault);
  };

  /**
   * Where the app stands on the server signed in to, which the vault opened
   * last is on, or was when nothing says otherwise: that vault, from the
   * local cache when the server cannot be reached; the only vault on the
   * server when there is nothing else to choose; else the list.
   */
  const startOnServer = async (connection: Connection, last: VaultSummary | undefined) => {
    const server = connection.server;
    const answer = await askServer(connection);
    if (answer._tag === "Trouble" && answer.trouble === "unreachable" && last !== undefined) {
      return { _tag: "Ready", ...(await openOn(server, last)) } as const;
    }
    const vaults = answer._tag === "SignedIn" ? answer.vaults : [];
    const chosen = vaults.find((vault) => vault.id === last?.id);
    if (chosen !== undefined) return { _tag: "Ready", ...(await openOn(server, chosen)) } as const;
    const list: VaultList = { ...(await local.list()), server: answer };
    const [only, ...others] = vaults;
    if (only !== undefined && others.length === 0 && list.folders.length === 0) {
      return { _tag: "Ready", ...(await openOnServer(server, only)) } as const;
    }
    return { _tag: "List", list } as const;
  };

  /** Every vault this device knows of: the folders, and the server's vaults. */
  const listAll = async (): Promise<VaultList> => {
    const connection = loadConnection();
    const folders = await local.list();
    return connection === undefined ? folders : { ...folders, server: await askServer(connection) };
  };

  let callback = options.callback;
  /**
   * Finishing the sign-in the page came back from, shared by every start:
   * React's StrictMode starts twice at once, and a code is exchanged once.
   */
  let signingIn: Promise<ServerVaults | undefined> | undefined;

  const signIn = async (address: string): AsyncResult<void, SignInFailed> => {
    const server = originOf(address);
    if (server === undefined) return err(new SignInFailed("invalidAddress"));
    const at = serverAt(server, options.fetch);
    const trouble = await at.compatibility();
    if (trouble !== undefined && trouble !== "signedOut") return err(new SignInFailed(trouble));
    const endpoints = await at.endpoints();
    if (endpoints._tag === "Err") return err(new SignInFailed("unreachable"));
    const verifier = randomString();
    const state = randomString();
    options.settings.write(
      SIGN_IN_KEY,
      JSON.stringify({ server, tokenEndpoint: endpoints.value.token, verifier, state }),
    );
    const url = new URL(endpoints.value.authorize);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "read write",
      state,
      code_challenge: await challengeOf(verifier),
      code_challenge_method: "S256",
      resource: server,
    }).toString();
    options.redirect(url.toString());
    return ok(undefined);
  };

  const signedInServer = (): Result<Connection, ServerRequestFailed> => {
    const connection = loadConnection();
    return connection === undefined
      ? err(new ServerRequestFailed("Not signed in to a Kushi server."))
      : ok(connection);
  };

  const server: ServerSignIn = {
    suggestedAddress: options.appOrigin,
    signIn,
    choose: (vault) => openOnServer(loadConnection()?.server ?? "", vault),
    create: async (name) => {
      const connection = signedInServer();
      if (connection._tag === "Err") return connection;
      const created = await serverAt(connection.value.server, options.fetch).createVault(
        await accessToken(),
        name,
      );
      if (created._tag === "Err") return err(new ServerRequestFailed(created.error));
      return ok(await openOnServer(connection.value.server, created.value));
    },
    canSyncToFolder: showDirectoryPicker !== undefined,
    setOfflineAccess: (vault, access) => {
      const connection = loadConnection();
      if (connection !== undefined) {
        writeOfflineAccess(options.settings, connection.server, vault.id, access);
      }
    },
  };

  return {
    start: async (): Promise<VaultStart> => {
      if (callback !== undefined) {
        signingIn = finishSignIn(callback);
        callback = undefined;
      }
      const failed = await signingIn;
      if (failed !== undefined)
        return { _tag: "List", list: { ...(await local.list()), server: failed } };
      const connection = loadConnection();
      const last = loadLast();
      if (connection !== undefined && last?.kind !== "local") {
        return startOnServer(connection, last?.vault ?? connection.vault);
      }
      const started = await local.start();
      if (started._tag === "Ready" || connection === undefined) return started;
      return { _tag: "List", list: { ...started.list, server: await askServer(connection) } };
    },
    list: listAll,
    open: async () => {
      const opened = await local.open();
      if (opened._tag === "Ok" && opened.value._tag === "Opened") saveLast({ kind: "local" });
      return opened;
    },
    openFolder: async (id) => {
      const opened = await local.openFolder(id);
      if (opened._tag === "Resumed") saveLast({ kind: "local" });
      return opened;
    },
    server,
  };
};
