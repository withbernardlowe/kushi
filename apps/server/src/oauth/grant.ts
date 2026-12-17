// What an OAuth grant lets its client do: the scopes (`read`, `write`) and
// the vaults the user ticked on the consent page, kept in the grant's props
// (encrypted by the OAuth provider). The API, and later MCP, check both on
// every request with `vaultAccess`.
import type { OAuthResourceAuth } from "@cloudflare/workers-oauth-provider";
import type { VaultSummary } from "@kushi/core/sync/http-server-vault.ts";
import type { Env } from "../env.ts";
import { accounts } from "../auth/session.ts";
import { grantOf } from "./grants.ts";

/** The scopes there are. `write` comes with `read`. */
export const SCOPES = ["read", "write"] as const;
export type Scope = (typeof SCOPES)[number];

/** The props of a grant: the vaults it covers; "all" includes vaults made later. */
export type GrantProps = { readonly vaults: "all" | readonly string[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A grant's props as stored; undefined when they are not a grant of this server. */
export const parseGrantProps = (value: unknown): GrantProps | undefined => {
  if (!isRecord(value)) return undefined;
  const vaults = value["vaults"];
  if (vaults === "all") return { vaults };
  if (Array.isArray(vaults) && vaults.every((id) => typeof id === "string")) {
    return { vaults: vaults.filter((id) => typeof id === "string") };
  }
  return undefined;
};

/** Whether the grant covers the vault `id`. */
const covers = (props: GrantProps, id: string): boolean =>
  props.vaults === "all" || props.vaults.includes(id);

/** The vaults of the grant's account that the grant covers. */
export const grantedVaults = async (
  env: Env,
  auth: OAuthResourceAuth,
  props: GrantProps,
): Promise<VaultSummary[]> => {
  if (auth.userId === undefined) return [];
  const owned = await accounts(env).vaults(auth.userId);
  return owned.filter((vault) => covers(props, vault.id));
};

/**
 * The grant a request's token belongs to. A vault's history tells devices
 * apart by it, as each client on each device signs in on its own.
 */
export const grantIdOf = (auth: OAuthResourceAuth): string => grantOf(auth.token)?.id ?? "";

export type VaultAccess =
  | { readonly _tag: "Allowed" }
  /** The vault is not the account's, or the grant does not cover it. */
  | { readonly _tag: "NotGranted" }
  /** The grant covers the vault, but not with the scope the request needs. */
  | { readonly _tag: "InsufficientScope"; readonly needed: readonly Scope[] };

/**
 * Whether a request with this token may `need` the vault `id`: the vault is
 * the account's, the grant covers it, and the token has the scope.
 */
export const vaultAccess = async (
  env: Env,
  auth: OAuthResourceAuth,
  props: GrantProps,
  id: string,
  need: Scope,
): Promise<VaultAccess> => {
  const granted = await grantedVaults(env, auth, props);
  if (!granted.some((vault) => vault.id === id)) return { _tag: "NotGranted" };
  return auth.scope.includes(need)
    ? { _tag: "Allowed" }
    : { _tag: "InsufficientScope", needed: need === "write" ? SCOPES : ["read"] };
};
