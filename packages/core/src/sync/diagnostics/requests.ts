// The requests a device makes to a server's API, joined with what the server
// logs of them: each carries the ID of its operation and one of its own, and
// is recorded with both.
import { encodeUtf8 } from "../../lib/utf8/index.ts";
import type { Fetch, HttpInit } from "../http-server-vault.ts";
import { ServerUnreachable } from "../protocol.ts";
import { type DiagnosticId, errorTagOf } from "./field.ts";
import { OPERATION_HEADER, REQUEST_HEADER } from "./http.ts";
import { API_ROUTES } from "./kinds/server-request.ts";
import type { Recorder } from "./recorder.ts";

const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const;

/** The route of the API the URL path `path` asks for; undefined when it is not the API's. */
export const apiRouteOf = (path: string): (typeof API_ROUTES)[number] | "unknown" | undefined => {
  if (path === "/api/vaults") return "vaults";
  if (!path.startsWith("/api/")) return undefined;
  const name = /^\/api\/vaults\/[^/]+\/([^/]+)$/.exec(path)?.[1];
  return API_ROUTES.find((route) => route === name && route !== "vaults") ?? "unknown";
};

const bodyBytes = (body: HttpInit["body"]): number | undefined =>
  body === undefined ? undefined : (typeof body === "string" ? encodeUtf8(body) : body).byteLength;

/**
 * `fetch`, whose requests to the API carry their IDs and are recorded with
 * `recorder`, as part of `operation`, or each as one of its own. The rest go
 * out as they are: a server's `/.well-known/kushi` answers no preflight,
 * which a header of our own would call for. The Diagnostic Log's own
 * requests (./client.ts) do not go through it.
 */
export const recordingFetch =
  (
    fetch: Fetch,
    {
      recorder,
      newId,
      operation,
      fileWithin,
    }: {
      readonly recorder: Recorder;
      readonly newId: () => DiagnosticId | undefined;
      readonly operation?: DiagnosticId | undefined;
      /**
       * Leaves out the requests for a file answered with success in `ms` by
       * the clock `elapsed`: a sync, which makes many, tells of them in all.
       */
      readonly fileWithin?: { readonly ms: number; readonly elapsed: () => number } | undefined;
    },
  ): Fetch =>
  async (url, init) => {
    const route = apiRouteOf(
      (/^https?:\/\/[^/?#]+([^?#]*)/i.exec(url)?.[1] ?? url).split(/[?#]/)[0] ?? "",
    );
    const recorded =
      route === undefined ? undefined : recorder.start("ClientRequest", { operation });
    if (route === undefined || recorded?.id === undefined) return fetch(url, init);
    const request = newId();
    const asked = fileWithin?.elapsed() ?? 0;
    const leftOut = (status: number): boolean =>
      fileWithin !== undefined &&
      route === "files" &&
      status < 400 &&
      fileWithin.elapsed() - asked <= fileWithin.ms;
    const about = {
      route,
      method: METHODS.find((method) => method === init.method),
      requestBytes: bodyBytes(init.body),
      request,
    };
    const sent = fetch(url, {
      ...init,
      headers: {
        ...init.headers,
        [OPERATION_HEADER]: recorded.id,
        ...(request === undefined ? {} : { [REQUEST_HEADER]: request }),
      },
    });
    void sent.then(
      ({ status }) => {
        if (!leftOut(status)) recorded.end({ ...about, status });
      },
      (cause: unknown) =>
        recorded.end({ ...about, error: errorTagOf(new ServerUnreachable(cause)) }),
    );
    return sent;
  };
