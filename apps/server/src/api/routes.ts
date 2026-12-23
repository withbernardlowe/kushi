// The API under /api/: vaults and the sync protocol over HTTP, in the wire
// format of @kushi/core/sync/http-server-vault.ts. Two kinds of bearer get
// here (ADR 0014): an OAuth token the provider has checked (and answers CORS
// for), and an integration key ../access/key-requests.ts has checked. This
// checks the protocol version, then the credential's reach and abilities.
import { WorkerEntrypoint } from "cloudflare:workers";
import { insufficientScope, type OAuthResourceContext } from "@cloudflare/workers-oauth-provider";
import { fromPromise, match } from "@kushi/core/lib/result/index.ts";
import { isWithin, type NotePath, parseNotePath } from "@kushi/core/core/vault/index.ts";
import {
  API_VERSION_HEADER,
  HASH_HEADER,
  parseReport,
  VERSION_HEADER,
} from "@kushi/core/sync/http-server-vault.ts";
import {
  activityLimit,
  API_VERSION,
  checkApiVersion,
  type Moved,
  type Report,
  REPORTS_MAX,
  reportedPaths,
} from "@kushi/core/sync/protocol.ts";
import {
  extensionOf,
  fileAt,
  folderAt,
  type PathKeyBody,
} from "@kushi/core/sync/diagnostics/index.ts";
import { MAX_NAME_LENGTH } from "../auth/account-object.ts";
import { accounts } from "../auth/session.ts";
import { grantCredential, scopesFor } from "../oauth/grant.ts";
import {
  type Ability,
  abilitiesOf,
  access,
  actorOf,
  namedVersions,
  type Credential,
  inReach,
  reachableVaults,
  reachedVaults,
} from "../access/access.ts";
import { deviceEvents } from "../diagnostics/device-events.ts";
import { logAllowed, logMove } from "../diagnostics/request-log.ts";
import type { Env } from "../env.ts";
import { READ_PAGE, type VaultObject } from "../vault/vault-object.ts";
import { isRecord } from "@kushi/core/lib/record/index.ts";
import { NO_STORE, reply } from "../reply.ts";
import { answer, badRequest, refuse, refusal } from "./answers.ts";
import { namedActivity } from "./activity.ts";
import { appendToNote } from "./append.ts";
import { contentResponse, storeUpload } from "./files.ts";
import { thumbnailResponse } from "./thumbnails.ts";

/** Whether the client speaks a protocol version this server does. */
const speaksOurVersion = (request: Request): boolean => {
  const claimed = Number(request.headers.get(API_VERSION_HEADER) ?? "");
  return Number.isInteger(claimed) && checkApiVersion(claimed)._tag === "Ok";
};

const VAULT_ROUTE =
  /^\/api\/vaults\/([^/]+)\/(list|changes|search|files|thumbnail|folders|live|move|notes|history|version|trash|append|activity|reports|path-key|diagnostics)$/;

/**
 * What a request needs: reading, appending, or changing something. A ticket
 * for a live connection only lets the client follow the changes, and a batch
 * read is POSTed but only reads: both are reading. Reports (回報) tell what
 * happened on a device that syncs, which a device that only reads does too;
 * so do the events of the Diagnostic Log (診斷紀錄).
 */
const abilityFor = (method: string, resource: string): Ability =>
  method === "GET" ||
  method === "HEAD" ||
  resource === "live" ||
  resource === "notes" ||
  resource === "reports" ||
  resource === "diagnostics"
    ? "read"
    : resource === "append"
      ? "append"
      : "write";

/**
 * The routes an integration key may call (ADR 0014); every other one, and
 * creating a vault, refuses keys.
 */
const KEY_ROUTES: ReadonlySet<string> = new Set([
  "GET list",
  "GET search",
  "GET files",
  "PUT files",
  "DELETE files",
  "POST append",
]);

/** The routes about one file or folder, named by `?path=`. */
const PATH_RESOURCES: ReadonlySet<string> = new Set([
  "files",
  "thumbnail",
  "folders",
  "history",
  "version",
  "append",
]);

/** The refusal of a request within reach that needs an ability the credential lacks. */
const missingAbility = (credential: Credential, missing: Ability): Response => {
  // An OAuth client hears which scope to ask for.
  const headers =
    credential._tag === "Grant"
      ? insufficientScope(credential.auth, [...scopesFor(missing)]).headers
      : {};
  return refuse(403, { error: "forbidden", missing }, headers);
};

/**
 * The API's own response headers that clients read. A browser hides them from
 * an app on another origin unless `Access-Control-Expose-Headers` names them;
 * the OAuth provider, which answers CORS, adds its own names to these.
 */
const EXPOSED_HEADERS = [VERSION_HEADER, HASH_HEADER].join(", ");

/** The API's handler for OAuth tokens, behind the OAuth provider. */
export class ApiHandler extends WorkerEntrypoint {
  declare readonly ctx: OAuthResourceContext<Record<string, unknown>>;

  override async fetch(request: Request): Promise<Response> {
    const credential = grantCredential(this.ctx.auth, this.ctx.props);
    if (credential === undefined) {
      return speaksOurVersion(request)
        ? refuse(403, { error: "forbidden" })
        : refuse(400, { error: "incompatible_api_version", server: API_VERSION });
    }
    const response = await answerApi(request, this.env, credential);
    response.headers.set("Access-Control-Expose-Headers", EXPOSED_HEADERS);
    return response;
  }
}

/** Answers an API request made with `credential`, already checked to be valid. */
export const answerApi = (request: Request, env: Env, credential: Credential): Promise<Response> =>
  new Api(env, credential).fetch(request);

/** The API for one request's credential. */
class Api {
  constructor(
    private readonly env: Env,
    private readonly credential: Credential,
  ) {}

  async fetch(request: Request): Promise<Response> {
    if (!speaksOurVersion(request)) {
      return refuse(400, { error: "incompatible_api_version", server: API_VERSION });
    }
    const url = new URL(request.url);

    if (url.pathname === "/api/vaults") {
      if (request.method === "GET") {
        return reply(200, { vaults: await reachableVaults(this.env, this.credential) });
      }
      if (request.method === "POST") return this.createVault(request);
      return reply(405, { error: "method_not_allowed" }, { Allow: "GET, POST" });
    }

    const route = VAULT_ROUTE.exec(url.pathname);
    if (route?.[1] === undefined || route[2] === undefined) {
      return refuse(404, { error: "no_such_route" });
    }
    const vaultId = decodeURIComponent(route[1]);
    const resource = route[2];
    if (
      this.credential._tag === "IntegrationKey" &&
      !KEY_ROUTES.has(`${request.method} ${resource}`)
    ) {
      return refuse(403, { error: "forbidden" });
    }
    const parsedPath = PATH_RESOURCES.has(resource)
      ? parseNotePath(url.searchParams.get("path") ?? "")
      : undefined;
    const allowed = await access(this.env, this.credential, {
      vault: vaultId,
      need: abilityFor(request.method, resource),
      ...(parsedPath?._tag === "Ok" ? { path: parsedPath.value } : {}),
    });
    if (allowed._tag === "OutOfReach") return refuse(403, { error: "forbidden" });
    if (allowed._tag === "MissingAbility") return missingAbility(this.credential, allowed.missing);
    const path = parsedPath?._tag === "Ok" ? parsedPath.value : undefined;
    logAllowed(request, {
      vault: vaultId,
      ...(path === undefined
        ? {}
        : { path: resource === "folders" ? folderAt(path) : fileAt(path) }),
    });
    return this.vaultRoute(request, url, vaultId, resource);
  }

  /**
   * Creates a vault: only for a grant that can write to every vault, as the
   * new one is among them. Integration keys never do.
   */
  private async createVault(request: Request): Promise<Response> {
    const credential = this.credential;
    if (credential._tag === "IntegrationKey") return refuse(403, { error: "forbidden" });
    if (reachedVaults(credential.reach) !== "all" || !abilitiesOf(credential).includes("write")) {
      const challenge = insufficientScope(credential.auth, ["read", "write"]);
      return refuse(403, { error: "forbidden" }, challenge.headers);
    }
    const body = await fromPromise(
      () => request.json<unknown>(),
      () => undefined,
    );
    const name = body._tag === "Ok" && isRecord(body.value) ? body.value["name"] : undefined;
    if (typeof name !== "string") return badRequest("A vault needs a name.");
    const created = await accounts(this.env).createVault(credential.accountId, name);
    return match(created, {
      Created: ({ vault }) => reply(201, vault),
      NameTaken: () => refuse(409, { error: "already_exists" }),
      InvalidName: () => badRequest(`A vault's name is 1 to ${MAX_NAME_LENGTH} characters.`),
    });
  }

  /** Who the request comes from, for the vault's history. */
  private actor(): string {
    return actorOf(this.credential);
  }

  /** Whether the credential's reach takes in `path` of the vault `vaultId`. */
  private reaches(vaultId: string, path: string): boolean {
    const parsed = parseNotePath(path);
    return parsed._tag === "Ok" && inReach(this.credential.reach, vaultId, parsed.value);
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

  /**
   * Logs the reports (回報) in the body, `{ "reports": [...] }`: at most
   * `REPORTS_MAX`. One of a kind this server does not know, or about a path
   * out of the credential's reach, is left out.
   */
  private async report(
    request: Request,
    vaultId: string,
    vault: DurableObjectStub<VaultObject>,
  ): Promise<Response> {
    const body = await fromPromise(
      () => request.json<unknown>(),
      () => undefined,
    );
    const raw = body._tag === "Ok" && isRecord(body.value) ? body.value["reports"] : undefined;
    if (!Array.isArray(raw) || raw.length > REPORTS_MAX) {
      return badRequest(`Reports come as \`reports\`, an array of at most ${REPORTS_MAX}.`);
    }
    const reports = raw.flatMap((each: unknown): Report[] => {
      const report = parseReport(each);
      return report !== undefined &&
        reportedPaths(report.event).every((path) => this.reaches(vaultId, path))
        ? [report]
        : [];
    });
    if (reports.length > 0) await vault.report(reports, this.actor());
    return new Response(null, { status: 204 });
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
    const outcome = await vault.move(from, to, options, this.actor());
    // One that failed may be of nothing at all: then a name with an extension is taken for a file's.
    const isFile =
      outcome._tag === "Ok"
        ? outcome.value.kind === "file"
        : extensionOf(from) !== undefined || expected !== undefined;
    const at = isFile ? fileAt : folderAt;
    logMove(request, at(from), at(to));
    return answer(outcome, ({ rewritten }) => reply(200, { rewritten } satisfies Moved));
  }

  private async vaultRoute(
    request: Request,
    url: URL,
    vaultId: string,
    resource: string,
  ): Promise<Response> {
    const vault = this.env.VAULT.get(this.env.VAULT.idFromName(vaultId));
    const route = `${request.method} ${resource}`;

    if (route === "GET path-key") {
      return reply(200, { key: await vault.pathKey() } satisfies PathKeyBody);
    }
    if (route === "POST diagnostics") return deviceEvents(request, vaultId);
    if (route === "GET list") {
      const listing = await vault.list();
      const entries = listing.entries.filter((entry) => this.reaches(vaultId, entry.path));
      return reply(200, { ...listing, entries });
    }
    if (route === "POST live") {
      // A cursor, when given, is checked now: the WebSocket could only say no without why.
      const cursor = url.searchParams.get("cursor");
      if (cursor !== null && (await vault.changesSince(cursor)) === undefined) {
        return refuse(410, { error: "cursor_expired" });
      }
      return reply(201, { ticket: await vault.issueTicket(this.actor()) });
    }
    if (route === "GET changes") {
      const changes = await vault.changesSince(url.searchParams.get("cursor") ?? "");
      return changes === undefined ? refuse(410, { error: "cursor_expired" }) : reply(200, changes);
    }
    if (route === "GET search") {
      const hits = await vault.search(url.searchParams.get("q") ?? "");
      return reply(200, { hits: hits.filter((hit) => this.reaches(vaultId, hit.path)) });
    }

    if (route === "POST notes") return this.readNotes(request, vault);
    if (route === "POST move") return this.move(request, vault);
    if (route === "POST reports") return this.report(request, vaultId, vault);
    if (route === "GET trash") return reply(200, { files: await vault.trash() });
    if (route === "GET activity") {
      const limit = Number(url.searchParams.get("limit") ?? undefined);
      const logged = await vault.activity(
        url.searchParams.get("before") ?? undefined,
        activityLimit(Number.isFinite(limit) ? { limit } : {}),
        url.searchParams.get("problems") === "1",
      );
      return reply(
        200,
        await namedActivity(this.env, url.origin, this.credential.accountId, logged),
      );
    }
    if (route === "POST trash") {
      const id = url.searchParams.get("id") ?? "";
      return answer(await vault.restoreTrashed(id, this.actor()), (restored) =>
        reply(201, restored),
      );
    }

    const parsedPath = parseNotePath(url.searchParams.get("path") ?? "");
    if (parsedPath._tag === "Err") return badRequest("`path` is not a path in a vault.");
    const path: NotePath = parsedPath.value;
    const ifMatch = request.headers.get("If-Match");
    const createOnly = request.headers.get("If-None-Match") === "*";

    switch (route) {
      case "POST append":
        return appendToNote(request, path, vault, this.actor());
      case "GET files": {
        const file = await vault.read(path);
        if (file._tag === "Err") return refusal(file.error);
        return contentResponse(this.env, file.value, {
          ...NO_STORE,
          "Content-Type": "application/octet-stream",
          [VERSION_HEADER]: file.value.version,
          [HASH_HEADER]: file.value.hash,
        });
      }
      case "GET thumbnail": {
        const file = await vault.read(path);
        return file._tag === "Err" ? refusal(file.error) : thumbnailResponse(this.env, file.value);
      }
      case "PUT files": {
        if (!createOnly && ifMatch === null) {
          return badRequest("A write needs If-Match or If-None-Match: *.");
        }
        const conflictOf = parseNotePath(url.searchParams.get("conflictOf") ?? "");
        const landing = !createOnly
          ? { expected: ifMatch ?? "" }
          : conflictOf._tag === "Ok"
            ? { create: true as const, conflictOf: conflictOf.value }
            : { create: true as const };
        const stored = await storeUpload(request, this.env, vault, path, landing, this.actor());
        if (stored instanceof Response) return stored;
        return answer(stored, (written) => reply(createOnly ? 201 : 200, written));
      }
      case "GET history": {
        const history = await vault.history(path);
        if (history._tag === "Err") return refusal(history.error);
        const versions = await namedVersions(this.env, this.credential.accountId, history.value);
        return reply(200, { versions });
      }
      case "GET version": {
        const version = await vault.readVersion(path, url.searchParams.get("id") ?? "");
        if (version._tag === "Err") return refusal(version.error);
        return contentResponse(this.env, version.value, {
          ...NO_STORE,
          "Content-Type": "application/octet-stream",
          [HASH_HEADER]: version.value.hash,
        });
      }
      case "POST version":
        if (ifMatch === null) return badRequest("A restore needs If-Match.");
        return answer(
          await vault.restoreVersion(path, url.searchParams.get("id") ?? "", ifMatch, this.actor()),
          (written) => reply(200, written),
        );
      case "DELETE files":
        if (ifMatch === null) return badRequest("A delete needs If-Match.");
        return answer(
          await vault.deleteFile(path, ifMatch, this.actor()),
          () => new Response(null, { status: 204 }),
        );
      case "PUT folders":
        if (!createOnly) return badRequest("A folder is created with If-None-Match: *.");
        return answer(
          await vault.createFolder(path, this.actor()),
          () => new Response(null, { status: 201 }),
        );
      case "DELETE folders":
        return answer(
          await vault.deleteFolder(path, this.actor()),
          () => new Response(null, { status: 204 }),
        );
      default:
        return reply(405, { error: "method_not_allowed" });
    }
  }
}
