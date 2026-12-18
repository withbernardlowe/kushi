// What an OAuth grant lets its client do: the scopes (`read`, `write`) and
// the vaults the user ticked on the consent page, kept in the grant's props
// (encrypted by the OAuth provider). The API and MCP turn them into a
// `Credential` and check it with `access` (../access/access.ts).
import type { OAuthResourceAuth } from "@cloudflare/workers-oauth-provider";
import type { Ability, Credential } from "../access/access.ts";
import { grantOf } from "./grants.ts";
import { isRecord } from "@kushi/core/lib/record/index.ts";

/** The scopes there are. `write` comes with `read`. */
export const SCOPES = ["read", "write"] as const;
export type Scope = (typeof SCOPES)[number];

/** The props of a grant: the vaults it covers; "all" includes vaults made later. */
export type GrantProps = { readonly vaults: "all" | readonly string[] };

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

/**
 * The credential of a request the OAuth provider let through: the grant
 * behind its token, its vaults as the reach and its scopes. Undefined when
 * the token's props are not a grant of this server.
 */
export const grantCredential = (
  auth: OAuthResourceAuth,
  rawProps: unknown,
): Extract<Credential, { readonly _tag: "Grant" }> | undefined => {
  const props = parseGrantProps(rawProps);
  const grant = grantOf(auth.token);
  if (props === undefined || grant === undefined) return undefined;
  return {
    _tag: "Grant",
    accountId: grant.accountId,
    grantId: grant.id,
    reach: { _tag: "Vaults", vaults: props.vaults },
    scope: auth.scope,
    auth,
  };
};

/**
 * The scopes an OAuth client must ask for to get `missing`, for the
 * insufficient_scope challenge.
 */
export const scopesFor = (missing: Ability): readonly Scope[] =>
  missing === "read" ? ["read"] : SCOPES;
