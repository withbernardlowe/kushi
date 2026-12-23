// A Kushi server over HTTP: the vault list and the API version here, each
// vault through the sync protocol's HTTP client in @kushi/core.
import { createHash } from "node:crypto";
import { type AsyncResult, err, fromPromise, ok } from "@kushi/core/lib/result/index.ts";
import {
  API_VERSION,
  Forbidden,
  ServerUnreachable,
  type RequestError,
  Unauthenticated,
} from "@kushi/core/sync/protocol.ts";
import {
  API_VERSION_HEADER,
  apiPaths,
  createHttpServerVault,
  type Fetch,
  type HttpResponse,
  type OpenSocket,
  type VaultSummary,
} from "@kushi/core/sync/http-server-vault.ts";
import { type OpenServer, VaultNameTaken } from "./server.ts";
import { isRecord } from "@kushi/core/lib/record/index.ts";

const parseSummary = (value: unknown): VaultSummary | undefined =>
  isRecord(value) && typeof value["id"] === "string" && typeof value["name"] === "string"
    ? { id: value["id"], name: value["name"] }
    : undefined;

const jsonOf = async (response: HttpResponse): AsyncResult<unknown, ServerUnreachable> =>
  fromPromise(response.json(), (cause) => new ServerUnreachable(cause));

/** Opens Kushi servers with `fetch`. */
export const httpOpenServer =
  (fetch: Fetch, openSocket?: OpenSocket): OpenServer =>
  (origin, accessToken) => {
    const send = async (
      method: string,
      path: string,
      body?: string,
    ): AsyncResult<HttpResponse, RequestError> => {
      const token = await accessToken();
      const sent = await fromPromise(
        () =>
          fetch(`${origin}${path}`, {
            method,
            headers: {
              Authorization: `Bearer ${token}`,
              [API_VERSION_HEADER]: String(API_VERSION),
              ...(body === undefined ? {} : { "Content-Type": "application/json" }),
            },
            ...(body === undefined ? {} : { body }),
          }),
        (cause) => new ServerUnreachable(cause),
      );
      if (sent._tag === "Err") return sent;
      const status = sent.value.status;
      if (status === 401) return err(new Unauthenticated());
      if (status === 403) return err(new Forbidden());
      return ok(sent.value);
    };

    return {
      apiVersion: async () => {
        const sent = await fromPromise(
          () => fetch(`${origin}/.well-known/kushi`, { method: "GET", headers: {} }),
          (cause) => new ServerUnreachable(cause),
        );
        if (sent._tag === "Err") return sent;
        const body = await jsonOf(sent.value);
        if (body._tag === "Err") return body;
        const version = isRecord(body.value) ? body.value["apiVersion"] : undefined;
        return typeof version === "number"
          ? ok(version)
          : err(new ServerUnreachable(`${origin}/.well-known/kushi has no apiVersion`));
      },
      listVaults: async () => {
        const sent = await send("GET", apiPaths.vaults);
        if (sent._tag === "Err") return sent;
        const body = await jsonOf(sent.value);
        if (body._tag === "Err") return body;
        const raw = isRecord(body.value) ? body.value["vaults"] : undefined;
        const vaults = Array.isArray(raw) ? raw.map(parseSummary) : [undefined];
        return vaults.every((vault) => vault !== undefined)
          ? ok(vaults)
          : err(new ServerUnreachable("the vault list is not the protocol"));
      },
      createVault: async (name) => {
        const sent = await send("POST", apiPaths.vaults, JSON.stringify({ name }));
        if (sent._tag === "Err") return sent;
        if (sent.value.status === 409) return err(new VaultNameTaken(name));
        const body = await jsonOf(sent.value);
        if (body._tag === "Err") return body;
        const created = sent.value.status === 201 ? parseSummary(body.value) : undefined;
        return created === undefined
          ? err(new ServerUnreachable(`creating a vault answered HTTP ${sent.value.status}`))
          : ok(created);
      },
      vault: (id, through = (plain) => plain) =>
        createHttpServerVault({
          server: origin,
          vault: id,
          accessToken,
          fetch: through(fetch),
          ...(openSocket === undefined ? {} : { openSocket }),
          hash: async (content) => createHash("sha256").update(content).digest("hex"),
        }),
    };
  };
