// Integration keys for the server's tests: created and revoked through the
// account page's routes, as the owner would, and used as bearer tokens.
import { exports as worker } from "cloudflare:workers";
import { panic } from "@kushi/core/lib/result/index.ts";
import { type Browser, ORIGIN } from "../oauth/testing.ts";

/** What the owner fills in on the account page's form. */
export type KeyForm = {
  readonly name: string;
  /** "all", or the IDs of the vaults ticked. */
  readonly vaults: "all" | readonly string[];
  readonly abilities: readonly string[];
  /** When the key stops working, in milliseconds since the epoch; never when left out. */
  readonly expiresAt?: number | null;
  /** How far the key reaches in its one vault; the whole vault when left out. */
  readonly reach?: "vault" | "folder" | "file";
  /** The folder or file, for a reach of "folder" or "file". */
  readonly path?: string;
};

/** The answer to creating a key: the only time the whole key is shown. */
export type CreatedKey = { readonly id: string; readonly key: string; readonly name: string };

/** Creates an integration key on the owner's signed-in browser. */
export const createIntegrationKey = async (owner: Browser, form: KeyForm): Promise<CreatedKey> => {
  const response = await owner.postJson("/auth/integration-keys", form);
  if (response.status !== 201) {
    panic(`Creating a key: HTTP ${response.status} ${await response.text()}`);
  }
  return response.json<CreatedKey>();
};

/** A request to the server with `token` as the bearer, speaking this protocol version. */
export const call = (
  token: string,
  method: string,
  path: string,
  body?: string,
  headers: Record<string, string> = {},
): Promise<Response> =>
  worker.default.fetch(`${ORIGIN}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Kushi-Api-Version": "1", ...headers },
    ...(body === undefined ? {} : { body }),
  });
