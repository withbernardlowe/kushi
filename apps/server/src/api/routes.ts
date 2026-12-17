// The API under /api/: vaults and the sync protocol over HTTP, in the wire
// format of @kushi/core/sync/http-server-vault.ts. The OAuth provider has
// checked the bearer token before a request gets here and answers CORS for
// any origin; this checks the protocol version, the vault and the scope.
import { WorkerEntrypoint } from "cloudflare:workers";
import { insufficientScope, type OAuthResourceContext } from "@cloudflare/workers-oauth-provider";
import { fromPromise, match } from "@kushi/core/lib/result/index.ts";
import { isWithin, type NotePath, parseNotePath } from "@kushi/core/core/vault/index.ts";
import {
  API_VERSION_HEADER,
  type ErrorBody,
  HASH_HEADER,
  VERSION_HEADER,
} from "@kushi/core/sync/http-server-vault.ts";
import { API_VERSION, checkApiVersion } from "@kushi/core/sync/protocol.ts";
import { accounts } from "../auth/session.ts";
import {
  grantedVaults,
  grantIdOf,
  parseGrantProps,
  type Scope,
  vaultAccess,
} from "../oauth/grant.ts";
import { type Outcome, READ_PAGE, type VaultObject } from "../vault/vault-object.ts";

const NO_STORE = { "Cache-Control": "no-store" };

const reply = (status: number, body: unknown, headers: HeadersInit = {}): Response => {
  const response = Response.json(body, { status, headers });
  response.headers.set("Cache-Control", "no-store");
  return response;
};

const refuse = (status: number, body: ErrorBody, headers: HeadersInit = {}): Response =>
  reply(status, body, headers);

/** A request that does not fit the API at all: a client defect, not a protocol answer. */
const badRequest = (message: string): Response => reply(400, { error: "invalid_request", message });

const STATUS_OF: Record<ErrorBody["error"], number> = {
  not_found: 404,
  not_in_trash: 404,
  already_exists: 409,
  folder_not_empty: 409,
  version_conflict: 412,
  forbidden: 403,
  incompatible_api_version: 400,
  cursor_expired: 410,
};

/** The response for what a vault operation gave. */
const answer = <T>(outcome: Outcome<T>, ok: (value: T) => Response): Response =>
  outcome._tag === "Ok" ? ok(outcome.value) : refuse(STATUS_OF[outcome.error.error], outcome.error);

/** Whether the client speaks a protocol version this server does. */
const speaksOurVersion = (request: Request): boolean => {
  const claimed = Number(request.headers.get(API_VERSION_HEADER) ?? "");
  return Number.isInteger(claimed) && checkApiVersion(claimed)._tag === "Ok";
};

const VAULT_ROUTE =
  /^\/api\/vaults\/([^/]+)\/(list|changes|search|files|folders|live|move|notes|history|version|trash)$/;

/**
 * What a request needs: reading, or changing something. A ticket for a live
 * connection only lets the client follow the changes, and a batch read is
 * POSTed but only reads: both are reading.
 */
const scopeFor = (method: string, resource: string): Scope =>
  method === "GET" || method === "HEAD" || resource === "live" || resource === "notes"
    ? "read"
    : "write";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The API's handler, behind the OAuth provider. */
export class ApiHandler extends WorkerEntrypoint {
  declare readonly ctx: OAuthResourceContext<Record<string, unknown>>;

  override async fetch(request: Request): Promise<Response> {
    if (!speaksOurVersion(request)) {
      return refuse(400, { error: "incompatible_api_version", server: API_VERSION });
    }
    const props = parseGrantProps(this.ctx.props);
    if (props === undefined) return refuse(403, { error: "forbidden" });
    const auth = this.ctx.auth;
    const url = new URL(request.url);

    if (url.pathname === "/api/vaults") {
      if (request.method === "GET") {
        return reply(200, { vaults: await grantedVaults(this.env, auth, props) });
      }
      if (request.method === "POST") return this.createVault(request, props.vaults === "all");
      return reply(405, { error: "method_not_allowed" }, { Allow: "GET, POST" });
    }

    const route = VAULT_ROUTE.exec(url.pathname);
    if (route?.[1] === undefined || route[2] === undefined) {
      return reply(404, { error: "no_such_route" });
    }
    const vaultId = decodeURIComponent(route[1]);
    const access = await vaultAccess(
      this.env,
      auth,
      props,
      vaultId,
      scopeFor(request.method, route[2]),
    );
    if (access._tag === "NotGranted") return refuse(403, { error: "forbidden" });
    if (access._tag === "InsufficientScope") {
      // The challenge tells an OAuth client which scope to ask for.
      const challenge = insufficientScope(auth, [...access.needed]);
      return refuse(403, { error: "forbidden" }, challenge.headers);
    }
    return this.vaultRoute(request, url, vaultId, route[2]);
  }

  /** Creates a vault: only for a grant that can write to every vault, as the new one is among them. */
  private async createVault(request: Request, allVaults: boolean): Promise<Response> {
    const auth = this.ctx.auth;
    if (!allVaults || !auth.scope.includes("write") || auth.userId === undefined) {
      const challenge = insufficientScope(auth, ["read", "write"]);
      return refuse(403, { error: "forbidden" }, challenge.headers);
    }
    const body = await fromPromise(
      () => request.json<unknown>(),
      () => undefined,
    );
    const name = body._tag === "Ok" && isRecord(body.value) ? body.value["name"] : undefined;
    if (typeof name !== "string") return badRequest("A vault needs a name.");
    const created = await accounts(this.env).createVault(auth.userId, name);
    return match(created, {
      Created: ({ vault }) => reply(201, vault),
      NameTaken: () => refuse(409, { error: "already_exists" }),
      InvalidName: () => badRequest("A vault's name is 1 to 64 characters."),
    });
  }

  /** The device the request comes from, for the vault's history. */
  private device(): string {
    return grantIdOf(this.ctx.auth);
  }

  /**
   * A batch read (批次讀取): the notes among the paths in the body, one JSON
   * line each, streamed while the vault reads them page by page.
   */
  private async readNotes(
    request: Request,
    vault: DurableObjectStub<VaultObject>,
  ): Promise<Response> {
    const body = await fromPromise(
      () => request.json<unknown>(),
      () => undefined,
    );
    const raw = body._tag === "Ok" && isRecord(body.value) ? body.value["paths"] : undefined;
    if (!Array.isArray(raw)) return badRequest("A batch read needs `paths`, an array.");
    const paths: NotePath[] = [];
    for (const each of raw) {
      const parsed = parseNotePath(typeof each === "string" ? each : "");
      if (parsed._tag === "Err") return badRequest("Every one of `paths` is a path in a vault.");
      paths.push(parsed.value);
    }
    const encoder = new TextEncoder();
    let next = 0;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (next >= paths.length) {
          controller.close();
          return;
        }
        const page = paths.slice(next, next + READ_PAGE);
        next += READ_PAGE;
        const notes = await vault.readNotes(page);
        const lines = notes.map((note) => `${JSON.stringify(note)}\n`).join("");
        controller.enqueue(encoder.encode(lines));
      },
    });
    return new Response(stream, {
      headers: { ...NO_STORE, "Content-Type": "application/x-ndjson; charset=utf-8" },
    });
  }

  /** Moves a file or folder: the body is a `MoveBody`. */
  private async move(request: Request, vault: DurableObjectStub<VaultObject>): Promise<Response> {
    const body = await fromPromise(
      () => request.json<unknown>(),
      () => undefined,
    );
    const value = body._tag === "Ok" && isRecord(body.value) ? body.value : {};
    const path = (key: string) => {
      const raw = value[key];
      const parsed = parseNotePath(typeof raw === "string" ? raw : "");
      return parsed._tag === "Ok" ? parsed.value : undefined;
    };
    const from = path("from");
    const to = path("to");
    const links = value["links"];
    const expected = value["expected"];
    if (from === undefined || to === undefined) return badRequest("A move needs `from` and `to`.");
    if (links !== "rewrite" && links !== "keep") return badRequest("`links` is rewrite or keep.");
    if (expected !== undefined && typeof expected !== "string") {
      return badRequest("`expected` is a version.");
    }
    if (to !== from && isWithin(to, from)) return badRequest("Nothing moves inside itself.");
    const options = { links, ...(expected === undefined ? {} : { expected }) } as const;
    return answer(await vault.move(from, to, options, this.device()), (moved) => reply(200, moved));
  }

  private async vaultRoute(
    request: Request,
    url: URL,
    vaultId: string,
    resource: string,
  ): Promise<Response> {
    const vault = this.env.VAULT.get(this.env.VAULT.idFromName(vaultId));
    const route = `${request.method} ${resource}`;

    if (route === "GET list") return reply(200, await vault.list());
    if (route === "POST live") {
      // A cursor, when given, is checked now: the WebSocket could only say no without why.
      const cursor = url.searchParams.get("cursor");
      if (cursor !== null && (await vault.changesSince(cursor)) === undefined) {
        return refuse(410, { error: "cursor_expired" });
      }
      return reply(201, { ticket: await vault.issueTicket(this.device()) });
    }
    if (route === "GET changes") {
      const changes = await vault.changesSince(url.searchParams.get("cursor") ?? "");
      return changes === undefined ? refuse(410, { error: "cursor_expired" }) : reply(200, changes);
    }
    if (route === "GET search") {
      return reply(200, { hits: await vault.search(url.searchParams.get("q") ?? "") });
    }

    if (route === "POST notes") return this.readNotes(request, vault);
    if (route === "POST move") return this.move(request, vault);
    if (route === "GET trash") return reply(200, { files: await vault.trash() });
    if (route === "POST trash") {
      const id = url.searchParams.get("id") ?? "";
      return answer(await vault.restoreTrashed(id, this.device()), (restored) =>
        reply(201, restored),
      );
    }

    const parsedPath = parseNotePath(url.searchParams.get("path") ?? "");
    if (parsedPath._tag === "Err") return badRequest("`path` is not a path in a vault.");
    const path: NotePath = parsedPath.value;
    const ifMatch = request.headers.get("If-Match");
    const createOnly = request.headers.get("If-None-Match") === "*";

    switch (route) {
      case "GET files":
        return answer(
          await vault.read(path),
          (file) =>
            new Response(file.content, {
              headers: {
                ...NO_STORE,
                "Content-Type": "application/octet-stream",
                [VERSION_HEADER]: file.version,
                [HASH_HEADER]: file.hash,
              },
            }),
        );
      case "PUT files": {
        const content = new Uint8Array(await request.arrayBuffer());
        if (createOnly) {
          return answer(await vault.create(path, content, this.device()), (written) =>
            reply(201, written),
          );
        }
        if (ifMatch === null) return badRequest("A write needs If-Match or If-None-Match: *.");
        return answer(await vault.write(path, content, ifMatch, this.device()), (written) =>
          reply(200, written),
        );
      }
      case "GET history":
        return answer(await vault.history(path), (versions) => reply(200, { versions }));
      case "GET version":
        return answer(
          await vault.readVersion(path, url.searchParams.get("id") ?? ""),
          (version) =>
            new Response(version.content, {
              headers: {
                ...NO_STORE,
                "Content-Type": "application/octet-stream",
                [HASH_HEADER]: version.hash,
              },
            }),
        );
      case "POST version":
        if (ifMatch === null) return badRequest("A restore needs If-Match.");
        return answer(
          await vault.restoreVersion(
            path,
            url.searchParams.get("id") ?? "",
            ifMatch,
            this.device(),
          ),
          (written) => reply(200, written),
        );
      case "DELETE files":
        if (ifMatch === null) return badRequest("A delete needs If-Match.");
        return answer(
          await vault.deleteFile(path, ifMatch),
          () => new Response(null, { status: 204 }),
        );
      case "PUT folders":
        if (!createOnly) return badRequest("A folder is created with If-None-Match: *.");
        return answer(await vault.createFolder(path), () => new Response(null, { status: 201 }));
      case "DELETE folders":
        return answer(await vault.deleteFolder(path), () => new Response(null, { status: 204 }));
      default:
        return reply(405, { error: "method_not_allowed" });
    }
  }
}
