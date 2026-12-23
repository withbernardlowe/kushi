// A Kushi server for the app's tests: its OAuth endpoints, its list of
// vaults and the vaults themselves, in memory. It checks what a real server
// checks of a sign-in (the PKCE verifier, the client, the redirect URI), so
// a test that signs in proves the app sends what a server needs.
import type { NotePath } from "@kushi/core/core/vault/index.ts";
import { err, panic, type Result } from "@kushi/core/lib/result/index.ts";
import { isRecord } from "@kushi/core/lib/record/index.ts";
import {
  parsePathKey,
  parseSentEvents,
  type SentEvent,
} from "@kushi/core/sync/diagnostics/index.ts";
import type { Fetch, HttpResponse } from "@kushi/core/sync/http-server-vault.ts";
import {
  createMemoryServerVault,
  type MemoryServerSeed,
  type MemoryServerVault,
  ServerFailed,
  ServerUnreachable,
  type SizeLimits,
  Unauthenticated,
} from "@kushi/core/sync/index.ts";
import type { OpenServerVault } from "./kushi-server-source.ts";

const response = (status: number, body: unknown): HttpResponse => ({
  status,
  headers: { get: () => null },
  arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(body)).buffer,
  json: async () => body,
});

const base64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

const s256 = async (verifier: string): Promise<string> =>
  base64Url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );

type Issued = {
  readonly challenge: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly resource: string;
};

/** The key for path tokens (路徑代號) of every vault on the fake server. */
export const FAKE_PATH_KEY = parsePathKey("5e".repeat(32)) ?? panic("64 hex digits are a path key");

export type FakeKushiServer = ReturnType<typeof fakeKushiServer>;

/**
 * A Kushi server at `origin` holding `vaults` (seeds by vault name),
 * speaking protocol version `apiVersion`. Its tokens last an hour.
 */
export const fakeKushiServer = (options: {
  readonly origin?: string;
  readonly apiVersion?: number;
  readonly vaults: Readonly<Record<string, MemoryServerSeed>>;
  /** The size limits its vaults hold uploads to; every deployment's by default. */
  readonly limits?: SizeLimits;
  /** Whether it is from before the Diagnostic Log (診斷紀錄): it has no routes for it. */
  readonly withoutDiagnostics?: boolean;
}) => {
  const origin = options.origin ?? "https://kushi.test";
  const vaults = new Map<string, { name: string; vault: MemoryServerVault }>();
  const addVault = (name: string, seed: MemoryServerSeed) => {
    const id = `vault-${vaults.size + 1}`;
    vaults.set(id, {
      name,
      vault: createMemoryServerVault(
        seed,
        options.limits === undefined ? {} : { limits: options.limits },
      ),
    });
    return { id, name };
  };
  for (const [name, seed] of Object.entries(options.vaults)) addVault(name, seed);

  const codes = new Map<string, Issued>();
  const accessTokens = new Set<string>();
  const refreshTokens = new Set<string>();
  /** Every file read from a vault, by path, oldest first. */
  const reads: NotePath[] = [];
  /** The paths of each batch read, oldest first. */
  const batchReads: (readonly NotePath[])[] = [];
  /** Whether the server cannot be reached, as when the device is offline. */
  let offline = false;
  /** How many more files the server creates before it holds creates; undefined: no limit. */
  let createsLeft: number | undefined;
  /** The paths whose creates the server fails, as when it errs (5xx) on one file. */
  const failingCreates = new Set<string>();
  /** The creates held, each going through when let go. */
  let held: (() => void)[] = [];
  /** What happens once the next deletion of a file is asked for, before it is done. */
  let actBeforeDelete: (() => Promise<unknown>) | undefined;
  /** Each batch of diagnostic events devices sent: the vault's ID, and the events as sent. */
  const eventBatches: { readonly vault: string; readonly events: readonly SentEvent[] }[] = [];
  /** The bodies of those batches, as they came. */
  const eventBodies: string[] = [];
  /** How often the Diagnostic Log's routes were asked for. */
  let diagnosticsAsked = 0;
  let issued = 0;

  const newTokens = () => {
    issued += 1;
    const access = `access-${issued}`;
    const refresh = `refresh-${issued}`;
    accessTokens.add(access);
    refreshTokens.add(refresh);
    return { access_token: access, refresh_token: refresh, expires_in: 3600, token_type: "bearer" };
  };

  const signedIn = (headers: Record<string, string>) =>
    accessTokens.has((headers["Authorization"] ?? "").replace(/^Bearer /, ""));

  const token = async (body: string): Promise<HttpResponse> => {
    const form = new URLSearchParams(body);
    if (form.get("grant_type") === "refresh_token") {
      const refresh = form.get("refresh_token") ?? "";
      if (!refreshTokens.delete(refresh)) return response(400, { error: "invalid_grant" });
      return response(200, newTokens());
    }
    const issuedFor = codes.get(form.get("code") ?? "");
    codes.delete(form.get("code") ?? "");
    if (
      issuedFor === undefined ||
      issuedFor.clientId !== form.get("client_id") ||
      issuedFor.redirectUri !== form.get("redirect_uri") ||
      issuedFor.resource !== form.get("resource") ||
      issuedFor.challenge !== (await s256(form.get("code_verifier") ?? ""))
    ) {
      return response(400, { error: "invalid_grant" });
    }
    return response(200, newTokens());
  };

  const fetch: Fetch = async (url, init) => {
    // As the browser's fetch does with no network: the promise rejects.
    if (offline) return Promise.reject(new TypeError("Failed to fetch"));
    if (!url.startsWith(origin)) return panic(`The fake server is at ${origin}, not ${url}`);
    const path = url.slice(origin.length);
    const route = `${init.method} ${path}`;
    if (route === "GET /.well-known/kushi") {
      return response(200, { apiVersion: options.apiVersion ?? 1 });
    }
    if (route === "GET /.well-known/oauth-authorization-server") {
      return response(200, {
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/oauth/token`,
      });
    }
    if (route === "POST /oauth/token") {
      return token(typeof init.body === "string" ? init.body : "");
    }
    if (path === "/api/vaults") {
      if (!signedIn(init.headers)) return response(401, { error: "invalid_token" });
      if (init.method === "GET") {
        return response(200, {
          vaults: [...vaults].map(([id, { name }]) => ({ id, name })),
        });
      }
      const name: unknown = JSON.parse(typeof init.body === "string" ? init.body : "{}");
      return response(
        201,
        addVault(
          typeof name === "object" &&
            name !== null &&
            "name" in name &&
            typeof name.name === "string"
            ? name.name
            : "",
          { files: {} },
        ),
      );
    }
    const diagnostics = /^\/api\/vaults\/([^/]+)\/(path-key|diagnostics)$/.exec(path);
    if (diagnostics?.[1] !== undefined) {
      diagnosticsAsked += 1;
      if (options.withoutDiagnostics === true) return response(404, { error: "no_such_route" });
      if (!signedIn(init.headers)) return response(401, { error: "invalid_token" });
      if (diagnostics[2] === "path-key") return response(200, { key: FAKE_PATH_KEY });
      const text = typeof init.body === "string" ? init.body : "{}";
      const body: unknown = JSON.parse(text);
      const events = isRecord(body) && Array.isArray(body["events"]) ? body["events"] : [];
      eventBodies.push(text);
      eventBatches.push({ vault: diagnostics[1], events: parseSentEvents(events) });
      return response(204, undefined);
    }
    return response(404, { error: "no_such_route" });
  };

  /** The vault named `name`, to change it as another device would. */
  const vault = (name: string): MemoryServerVault =>
    [...vaults.values()].find((entry) => entry.name === name)?.vault ??
    panic(`The fake server has no vault named ${name}`);

  /**
   * Opens a vault as the app would over HTTP: each request is refused
   * without a token the server gave and still accepts, and each file read
   * is recorded.
   */
  const openVault: OpenServerVault = ({ vault: id, accessToken }) => {
    const found = vaults.get(id) ?? panic(`The fake server has no vault ${id}`);
    const inner = found.vault;
    const guarded =
      <A extends unknown[], T>(
        call: (...args: A) => Promise<T>,
      ): ((...args: A) => Promise<T | Result<never, Unauthenticated | ServerUnreachable>>) =>
      async (...args) => {
        const given = await accessToken();
        if (offline) return err(new ServerUnreachable("offline"));
        return accessTokens.has(given) ? call(...args) : err(new Unauthenticated());
      };
    return {
      apiVersion: guarded(inner.apiVersion),
      list: guarded(inner.list),
      changesSince: guarded(inner.changesSince),
      subscribe: guarded(inner.subscribe),
      read: guarded(async (path: NotePath) => {
        reads.push(path);
        return inner.read(path);
      }),
      thumbnail: guarded(inner.thumbnail),
      readMany: guarded(async (paths: readonly NotePath[]) => {
        batchReads.push(paths);
        return inner.readMany(paths);
      }),
      write: guarded(inner.write),
      create: guarded(async (...args: Parameters<typeof inner.create>) => {
        if (createsLeft === 0) await new Promise<void>((resolve) => held.push(resolve));
        else if (createsLeft !== undefined) createsLeft -= 1;
        if (failingCreates.has(args[0])) return err(new ServerFailed(500));
        return inner.create(...args);
      }),
      createFolder: guarded(inner.createFolder),
      deleteFile: guarded(async (...args: Parameters<typeof inner.deleteFile>) => {
        const act = actBeforeDelete;
        actBeforeDelete = undefined;
        await act?.();
        return inner.deleteFile(...args);
      }),
      deleteFolder: guarded(inner.deleteFolder),
      move: guarded(inner.move),
      search: guarded(inner.search),
      history: guarded(inner.history),
      readVersion: guarded(inner.readVersion),
      restoreVersion: guarded(inner.restoreVersion),
      trash: guarded(inner.trash),
      restoreTrashed: guarded(inner.restoreTrashed),
      activity: guarded(inner.activity),
      report: guarded(inner.report),
    };
  };

  return {
    origin,
    fetch,
    openVault,
    vault,
    /** The diagnostic events (診斷紀錄) devices sent, oldest first, with what they were sent in. */
    diagnostics: () => ({
      batches: [...eventBatches],
      events: eventBatches.flatMap(({ events }) => events),
      bodies: [...eventBodies],
      asked: diagnosticsAsked,
    }),
    /** The paths of the files the app has read, oldest first. */
    reads: (): readonly string[] => [...reads],
    /** The paths of each batch read the app has made, oldest first. */
    batchReads: (): readonly (readonly string[])[] => [...batchReads],
    /** The server can no longer be reached (true), or can again (false). */
    setOffline: (on: boolean) => {
      offline = on;
    },
    /**
     * The server creates `count` more files, then holds every create
     * unanswered, so a test can catch an import halfway.
     */
    holdCreatesAfter: (count: number) => {
      createsLeft = count;
    },
    /** How many creates the server is holding unanswered now. */
    heldCreates: (): number => held.length,
    /** The server errs on every create of `path`, as a 500 would, and answers the rest. */
    failCreatesOf: (path: string) => {
      failingCreates.add(path);
    },
    /** Creates are answered again, the held ones first. */
    releaseCreates: () => {
      createsLeft = undefined;
      for (const release of held.splice(0)) release();
    },
    /** Creates are answered again; the held ones never are, as requests cut off when a tab closes. */
    dropHeldCreates: () => {
      createsLeft = undefined;
      held = [];
    },
    /**
     * Has `act` done once the app next asks to delete a file, before the
     * server looks at it: another device getting there first.
     */
    beforeNextDelete: (act: () => Promise<unknown>) => {
      actBeforeDelete = act;
    },
    /**
     * The person approves the sign-in the app sent the browser to at
     * `authorizeUrl`: the query the server sends the browser back with.
     */
    approve: (authorizeUrl: string): string => {
      const url = new URL(authorizeUrl);
      const params = url.searchParams;
      if (url.origin + url.pathname !== `${origin}/authorize`) {
        return panic(`Not this server's sign-in page: ${authorizeUrl}`);
      }
      if (params.get("code_challenge_method") !== "S256") return panic("PKCE must use S256");
      const code = `code-${codes.size + 1}-${Math.random()}`;
      codes.set(code, {
        challenge: params.get("code_challenge") ?? "",
        clientId: params.get("client_id") ?? "",
        redirectUri: params.get("redirect_uri") ?? "",
        resource: params.get("resource") ?? "",
      });
      return `?${new URLSearchParams({ code, state: params.get("state") ?? "" }).toString()}`;
    },
    /** Every access token given so far expires; refresh tokens still work. */
    expireAccessTokens: () => accessTokens.clear(),
    /** Takes back every token, as revoking the app's access would. */
    revokeAll: () => {
      accessTokens.clear();
      refreshTokens.clear();
    },
  };
};
