// Integration keys (整合金鑰, ADR 0014): what a key looks like, how its reach
// and abilities are stored and shown, and the form that creates one. The
// keys themselves live in the account's Durable Object
// (../auth/account-object.ts), by SHA-256 only.
import { isRecord } from "@kushi/core/lib/record/index.ts";
import { type Ability, isAbility, type Reach } from "./access.ts";

/** Every key starts so: people and secret scanners can tell it is Kushi's. */
export const KEY_PREFIX = "kushi_ik_";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
/** 40 characters of 62: about 238 random bits. */
const KEY_LENGTH = 40;

/**
 * A new key: the prefix and random letters and digits, so a double click
 * selects all of it. Bytes past the last whole multiple of 62 are dropped,
 * so every character is equally likely.
 */
export const newKey = (): string => {
  let key = "";
  while (key.length < KEY_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(KEY_LENGTH))) {
      if (byte < 248 && key.length < KEY_LENGTH) key += ALPHABET[byte % 62] ?? "";
    }
  }
  return `${KEY_PREFIX}${key}`;
};

/** Whether a bearer token is an integration key rather than an OAuth token. */
export const isIntegrationKey = (token: string): boolean => token.startsWith(KEY_PREFIX);

/**
 * The abilities a new key may be given: reading, writing, or both. Writing
 * includes appending; a key that only appends is not offered yet.
 */
export const KEY_ABILITIES: readonly Ability[] = ["read", "write"];

/** A key as the account page and its routes show it: never the key itself. */
export type KeyView = {
  readonly id: string;
  readonly name: string;
  readonly reach: Reach;
  readonly abilities: readonly Ability[];
  readonly createdAt: number;
  readonly lastUsedAt: number | null;
  /** When the key stops working by itself; null: never. */
  readonly expiresAt: number | null;
};

/** Whether the key has stopped working by itself at `now`. */
export const isExpired = (key: Pick<KeyView, "expiresAt">, now: number): boolean =>
  key.expiresAt !== null && key.expiresAt <= now;

/** A key's reach and abilities as stored, in JSON. */
export const storedReach = (reach: Reach): string => JSON.stringify(reach);
export const storedAbilities = (abilities: readonly Ability[]): string => JSON.stringify(abilities);

/** A reach as stored. Only this server writes it, so anything else is a defect upstream. */
export const parseStoredReach = (text: string): Reach | undefined => {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value) || value["_tag"] !== "Vaults") return undefined;
  const vaults = value["vaults"];
  if (vaults === "all") return { _tag: "Vaults", vaults };
  return Array.isArray(vaults) && vaults.every((id) => typeof id === "string")
    ? { _tag: "Vaults", vaults: vaults.filter((id) => typeof id === "string") }
    : undefined;
};

export const parseStoredAbilities = (text: string): Ability[] => {
  const value: unknown = JSON.parse(text);
  return Array.isArray(value) ? value.filter(isAbility) : [];
};

/** What the account page's form sends to create a key. */
export type KeyForm = {
  readonly name: string;
  readonly reach: Reach;
  readonly abilities: readonly Ability[];
  /** When the key stops working, in milliseconds since the epoch; null: never. */
  readonly expiresAt: number | null;
};

/**
 * The form's JSON body: `{ name, vaults: "all" | string[], abilities,
 * expiresAt?: number | null }`. The page sends the end of the day picked,
 * in the owner's time zone, as milliseconds since the epoch.
 * Undefined when it is not one; the name and the vaults are checked
 * against the account when the key is made.
 */
export const parseKeyForm = (value: unknown): KeyForm | undefined => {
  if (!isRecord(value)) return undefined;
  const name = value["name"];
  const vaults = value["vaults"];
  const abilities = value["abilities"];
  const expiry = value["expiresAt"] ?? null;
  const expiresAt =
    expiry === null
      ? null
      : typeof expiry === "number" && Number.isSafeInteger(expiry)
        ? expiry
        : undefined;
  if (expiresAt === undefined) return undefined;
  if (typeof name !== "string" || !Array.isArray(abilities) || abilities.length === 0) {
    return undefined;
  }
  const chosen = KEY_ABILITIES.filter((ability) => abilities.includes(ability));
  if (chosen.length !== new Set(abilities).size) return undefined;
  if (vaults === "all") {
    return { name, reach: { _tag: "Vaults", vaults }, abilities: chosen, expiresAt };
  }
  if (!Array.isArray(vaults) || vaults.length === 0) return undefined;
  const ids = vaults.filter((id) => typeof id === "string");
  if (ids.length !== vaults.length) return undefined;
  return {
    name,
    reach: { _tag: "Vaults", vaults: [...new Set(ids)] },
    abilities: chosen,
    expiresAt,
  };
};

/** A key as the routes answer it at `now`: the form's shape, with what the server adds. */
export const keyJson = (key: KeyView, now: number): Record<string, unknown> => ({
  id: key.id,
  name: key.name,
  vaults: key.reach.vaults,
  abilities: key.abilities,
  createdAt: key.createdAt,
  lastUsedAt: key.lastUsedAt,
  expiresAt: key.expiresAt,
  expired: isExpired(key, now),
});
