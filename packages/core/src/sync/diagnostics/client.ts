// The Diagnostic Log's own requests to a server: a batch of events, and a
// vault's key for path tokens. They are never recorded themselves
// (./requests.ts), or sending would give more to send.
import { isRecord } from "../../lib/record/index.ts";
import { fromPromise } from "../../lib/result/index.ts";
import {
  API_VERSION_HEADER,
  type Fetch,
  type HttpInit,
  type HttpResponse,
} from "../http-server-vault.ts";
import { API_VERSION } from "../protocol.ts";
import { type DiagnosticsBody, diagnosticsPaths, parsePathKeyBody } from "./http.ts";
import type { OutboxOptions } from "./outbox.ts";

/** What an `Outbox` sends with. */
export type DiagnosticsClient = Pick<OutboxOptions, "post" | "pathKey">;

export const createDiagnosticsClient = ({
  fetch,
  accessToken,
  now,
}: {
  /** The plain fetch, not one that records (`recordingFetch`). */
  readonly fetch: Fetch;
  /** The access token for the server at this origin; undefined when signed in to none or another. */
  readonly accessToken: (server: string) => Promise<string | undefined>;
  /** The time of day, in milliseconds. */
  readonly now: () => number;
}): DiagnosticsClient => {
  /** The answer to a request; undefined when none came, or none was made for want of a token. */
  const send = async (
    server: string,
    path: string,
    init: Pick<HttpInit, "method" | "body" | "keepalive">,
  ): Promise<HttpResponse | undefined> => {
    const answer = await fromPromise(
      async () => {
        const token = await accessToken(server);
        if (token === undefined) return undefined;
        return fetch(`${server}${path}`, {
          ...init,
          headers: {
            Authorization: `Bearer ${token}`,
            [API_VERSION_HEADER]: String(API_VERSION),
            ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
          },
        });
      },
      () => undefined,
    );
    return answer._tag === "Ok" ? answer.value : undefined;
  };

  const bodyOf = async (response: HttpResponse): Promise<unknown> => {
    const body = await fromPromise(
      () => response.json(),
      () => undefined,
    );
    return body._tag === "Ok" ? body.value : undefined;
  };

  return {
    post: async (server, vault, events) => {
      const body: DiagnosticsBody = { sentAt: now(), events };
      const response = await send(server, diagnosticsPaths.events(vault), {
        method: "POST",
        body: JSON.stringify(body),
        keepalive: true,
      });
      if (response === undefined) return "failed";
      const { status } = response;
      if (status >= 200 && status < 300) return "taken";
      if (status === 404) return "unsupported";
      if (status === 403) return "forbidden";
      if (status === 413) return "refused";
      if (status !== 400) return "failed";
      const refusal = await bodyOf(response);
      return isRecord(refusal) && refusal["error"] === "incompatible_api_version"
        ? "unsupported"
        : "refused";
    },
    pathKey: async (server, vault) => {
      const response = await send(server, diagnosticsPaths.pathKey(vault), { method: "GET" });
      if (response === undefined) return undefined;
      if (response.status === 404) return "unsupported";
      if (response.status === 403) return "forbidden";
      return response.status === 200 ? parsePathKeyBody(await bodyOf(response)) : undefined;
    },
  };
};
