// The request log: one diagnostic event for each request the server answers,
// in place of the invocation logs Workers would write, which hold the URL.
// `loggingRequest` wraps the whole Worker; the handlers inside tell it, by
// the request, what only they know. Nothing here holds a URL, a query, a
// header, or what a tool was given.
import type { McpServer } from "@modelcontextprotocol/server";
import {
  API_ROUTES,
  diagnosticId,
  MCP_TOOLS,
  type NewEvent,
  type Operation,
  OPERATION_HEADER,
  type RecordedPath,
  REQUEST_HEADER,
  type ServerRoute,
} from "@kushi/core/sync/diagnostics/index.ts";
import { isRecord } from "@kushi/core/lib/record/index.ts";
import type { Env } from "../env.ts";
import { serverRecorder } from "./log.ts";

type RequestEvent = NewEvent;
type Told = Partial<Pick<RequestEvent, "vault" | "path" | "to" | "tool" | "outcome">>;

type Answering = {
  readonly operation: Operation<"ServerRequest">;
  /** What the handlers told of the request so far. */
  told: Told;
  /** The tool called in it, which may go on after its answer began. */
  running: Promise<void> | undefined;
};

/** The requests being answered. */
const answering = new WeakMap<Request, Answering>();

const tell = (request: Request, told: Told): void => {
  const entry = answering.get(request);
  if (entry !== undefined) entry.told = { ...entry.told, ...told };
};

/**
 * Tells that `request` may do what it asks, in the vault with the ID `vault`,
 * to the file or folder at `path` when it is about one. Before that, both
 * are only what the client says, and stay out of the log.
 */
export const logAllowed = (
  request: Request,
  about: { readonly vault: string; readonly path?: RecordedPath },
): void => {
  tell(request, { vault: diagnosticId(about.vault), path: about.path });
  answering.get(request)?.operation.step("answer");
};

/** Tells where the move `request` asks for is from and to. */
export const logMove = (request: Request, path: RecordedPath, to: RecordedPath): void =>
  tell(request, { path, to });

type Callback = (...args: unknown[]) => unknown;
const isCallback = (value: unknown): value is Callback => typeof value === "function";
const isError = (result: unknown): boolean => isRecord(result) && result["isError"] === true;

/** Has every tool registered on `server` from now on tell how its call in `request` ended. */
export const loggingTools = (server: McpServer, request: Request): void => {
  const logged = (name: unknown, tool: Callback): Callback =>
    new Proxy(tool, {
      apply: (_target, self, args: unknown[]): Promise<unknown> => {
        tell(request, { tool: MCP_TOOLS.find((each) => each === name) });
        const call = async (): Promise<unknown> => Reflect.apply(tool, self, args);
        const result = call();
        const entry = answering.get(request);
        if (entry !== undefined) {
          entry.running = result.then(
            (value) => tell(request, { outcome: isError(value) ? "refused" : "ok" }),
            () => tell(request, { outcome: "failed" }),
          );
        }
        return result;
      },
    });
  // oxlint-disable-next-line typescript/unbound-method -- called on `server` below
  server.registerTool = new Proxy(server.registerTool, {
    apply: (register, _self, [name, config, tool]: unknown[]): unknown =>
      Reflect.apply(register, server, [name, config, isCallback(tool) ? logged(name, tool) : tool]),
  });
};

/** The API's own routes; `/api/vaults/<id>/<route>`. */
const VAULT_ROUTE = /^\/api\/vaults\/[^/]+\/([^/]+)$/;

/** What the URL's path asks for. */
const routeOf = (path: string): ServerRoute => {
  if (path === "/api/vaults") return "vaults";
  if (path.startsWith("/api/")) {
    const name = VAULT_ROUTE.exec(path)?.[1];
    return API_ROUTES.find((route) => route === name && route !== "vaults") ?? "unknown";
  }
  if (path === "/mcp" || path.startsWith("/mcp/")) return "mcp";
  if (path.startsWith("/live/")) return "live-connection";
  if (path === "/authorize") return "authorize";
  if (path === "/oauth/token") return "token";
  if (path === "/oauth/register") return "register";
  if (path.startsWith("/oauth/") || path.startsWith("/.well-known/")) return "metadata";
  if (path === "/login" || path === "/setup" || /^\/auth\/(?:register|login|logout)/.test(path)) {
    return "sign-in";
  }
  return path === "/account" || path.startsWith("/auth/") ? "account" : "app";
};

/** The routes of which only the kind, the status and the duration are logged; and for MCP, the tool. */
const BARE: ReadonlySet<ServerRoute> = new Set([
  "sign-in",
  "account",
  "authorize",
  "token",
  "register",
  "mcp",
]);

const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;

const bodySize = (request: Request): number | undefined => {
  const length = request.headers.get("Content-Length");
  return length !== null && /^\d+$/.test(length) ? Number(length) : undefined;
};

/** Answers `request` with `answer`, and logs it once that is done, failed or not. */
export const loggingRequest = async (
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  answer: () => Promise<Response>,
): Promise<Response> => {
  const route = routeOf(new URL(request.url).pathname);
  const isBare = BARE.has(route);
  const operation = serverRecorder(env, ctx).start("ServerRequest", {
    operation: isBare ? undefined : diagnosticId(request.headers.get(OPERATION_HEADER)),
  });
  const entry: Answering = { operation, told: {}, running: undefined };
  answering.set(request, entry);
  if (route !== "vaults" && API_ROUTES.some((each) => each === route)) operation.step("authorize");
  const end = (status: number): void =>
    operation.end({
      ...entry.told,
      ...(isBare
        ? {}
        : {
            method: METHODS.find((each) => each === request.method),
            requestBytes: bodySize(request),
            request: diagnosticId(request.headers.get(REQUEST_HEADER)),
          }),
      route,
      status,
    });
  // What stays when `answer` throws: Workers Logs has the exception itself.
  let status = 500;
  try {
    const response = await answer();
    ({ status } = response);
    return response;
  } finally {
    if (entry.running === undefined) end(status);
    else ctx.waitUntil(entry.running.then(() => end(status)));
  }
};
