// What a request's credential may do: one check for both kinds of bearer
// (ADR 0014). An OAuth grant covers vaults with its scopes; an integration
// key (整合金鑰) has a reach (範圍) and abilities (能力) of its own. The API
// and MCP ask `access` before they touch a vault, and filter what they list
// with `inReach`.
import type { OAuthResourceAuth } from "@cloudflare/workers-oauth-provider";
import { isWithin, type NotePath } from "@kushi/core/core/vault/index.ts";
import type { VaultSummary } from "@kushi/core/sync/http-server-vault.ts";
import type { HistoryVersion } from "@kushi/core/sync/protocol.ts";
import { unreachable } from "@kushi/core/lib/result/index.ts";
import type { Env } from "../env.ts";
import { accounts } from "../auth/session.ts";
import type { SavedVersion } from "../vault/vault-object.ts";

/**
 * What a credential may do. `write` (overwrite, create, delete) includes
 * `append`; `read` is apart, so an append-only key reads nothing. A new
 * integration key may be given any non-empty mix of them.
 */
export const ABILITIES = ["read", "append", "write"] as const;
export type Ability = (typeof ABILITIES)[number];

export const isAbility = (value: unknown): value is Ability =>
  ABILITIES.some((ability) => ability === value);

/**
 * Where a credential may reach: whole vaults (the ones listed, or "all",
 * which includes vaults made later), or, in one vault, a folder with
 * everything in it at any depth, or one file, which need not exist yet.
 * Folders and files go by note path, so one moved or renamed is out of reach.
 */
export type Reach =
  | { readonly _tag: "Vaults"; readonly vaults: "all" | readonly string[] }
  | { readonly _tag: "Folder"; readonly vault: string; readonly path: NotePath }
  | { readonly _tag: "File"; readonly vault: string; readonly path: NotePath };

/** The vaults a reach takes in, whole or in part. */
export const reachedVaults = (reach: Reach): "all" | readonly string[] =>
  reach._tag === "Vaults" ? reach.vaults : [reach.vault];

/** The bearer behind a request, once the server has checked it. */
export type Credential =
  | {
      readonly _tag: "Grant";
      readonly accountId: string;
      readonly grantId: string;
      readonly reach: Reach;
      /** The OAuth scopes: `read`, and `write` with it. */
      readonly scope: readonly string[];
      /** The provider's view of the token, for insufficient_scope challenges. */
      readonly auth: OAuthResourceAuth;
    }
  | {
      readonly _tag: "IntegrationKey";
      readonly accountId: string;
      readonly keyId: string;
      readonly reach: Reach;
      readonly abilities: readonly Ability[];
    };

/** What the credential may do, whatever its kind. */
export const abilitiesOf = (credential: Credential): readonly Ability[] => {
  switch (credential._tag) {
    case "Grant":
      return credential.scope.includes("write")
        ? ["read", "append", "write"]
        : credential.scope.includes("read")
          ? ["read"]
          : [];
    case "IntegrationKey":
      return credential.abilities.includes("write")
        ? [...new Set<Ability>([...credential.abilities, "append"])]
        : credential.abilities;
    default:
      return unreachable(credential);
  }
};

const KEY_ACTOR = "key:";

/**
 * Who changed a file, for a vault's history and its live connections: the
 * grant, or the key with a prefix that no grant ID has.
 */
export const actorOf = (credential: Credential): string => {
  switch (credential._tag) {
    case "Grant":
      return credential.grantId;
    case "IntegrationKey":
      return `${KEY_ACTOR}${credential.keyId}`;
    default:
      return unreachable(credential);
  }
};

/** The integration key behind an actor `actorOf` gave, if it was one. */
export const keyOfActor = (actor: string): string | undefined =>
  actor.startsWith(KEY_ACTOR) ? actor.slice(KEY_ACTOR.length) : undefined;

/**
 * Whether the reach takes in the vault `vaultId` and, when given, the path
 * `path` in it. Without a path, a reach into any part of the vault takes it
 * in: what such a request lists is filtered path by path.
 */
export const inReach = (reach: Reach, vaultId: string, path?: NotePath): boolean => {
  switch (reach._tag) {
    case "Vaults":
      return reach.vaults === "all" || reach.vaults.includes(vaultId);
    case "Folder":
      return reach.vault === vaultId && (path === undefined || isWithin(path, reach.path));
    case "File":
      return reach.vault === vaultId && (path === undefined || path === reach.path);
    default:
      return unreachable(reach);
  }
};

/** The vaults of the credential's account within its reach. */
export const reachableVaults = async (
  env: Env,
  credential: Credential,
): Promise<VaultSummary[]> => {
  const owned = await accounts(env).vaults(credential.accountId);
  return owned.filter((vault) => inReach(credential.reach, vault.id));
};

export type Access =
  | { readonly _tag: "Allowed" }
  /** The vault is not the account's, or the path or vault is outside the reach. */
  | { readonly _tag: "OutOfReach" }
  /** Within reach, but the credential may not do this. */
  | { readonly _tag: "MissingAbility"; readonly missing: Ability };

/**
 * Whether the credential may `need` the vault `vaultId`, at `path` when the
 * request is about one file or folder: the vault is the account's, the
 * reach takes it in, and the credential has the ability.
 */
export const access = async (
  env: Env,
  credential: Credential,
  request: { readonly vault: string; readonly path?: NotePath; readonly need: Ability },
): Promise<Access> => {
  if (!inReach(credential.reach, request.vault, request.path)) return { _tag: "OutOfReach" };
  const owned = await accounts(env).vaults(credential.accountId);
  if (!owned.some((vault) => vault.id === request.vault)) return { _tag: "OutOfReach" };
  return abilitiesOf(credential).includes(request.need)
    ? { _tag: "Allowed" }
    : { _tag: "MissingAbility", missing: request.need };
};

/** A version of a file as the API and MCP give it: the key that saved it, by name, if a key did. */
export type NamedVersion = HistoryVersion & {
  readonly integrationKey?: { readonly id: string; readonly name: string };
};

/**
 * The versions of a vault of `accountId`, with each key that saved one
 * named as it is called now; who else saved a version stays unsaid.
 */
export const namedVersions = async (
  env: Env,
  accountId: string,
  versions: readonly SavedVersion[],
): Promise<NamedVersion[]> => {
  const ids = [
    ...new Set(versions.map((version) => keyOfActor(version.device) ?? "").filter(Boolean)),
  ];
  const names: Record<string, string> =
    ids.length === 0 ? {} : await accounts(env).keyNames(accountId, ids);
  return versions.map(({ device, ...version }) => {
    const id = keyOfActor(device);
    const name = id === undefined ? undefined : names[id];
    return id === undefined || name === undefined
      ? version
      : { ...version, integrationKey: { id, name } };
  });
};
