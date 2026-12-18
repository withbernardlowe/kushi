// Integration keys (整合金鑰, ADR 0014): what a key looks like, how its reach
// and abilities are stored and shown, and the form that creates one. The
// keys themselves live in the account's Durable Object
// (../auth/account-object.ts), by SHA-256 only.
import { isRecord } from "@kushi/core/lib/record/index.ts";
import { parseNotePath } from "@kushi/core/core/vault/index.ts";
import { err, ok, type Result } from "@kushi/core/lib/result/index.ts";
import { type Ability, isAbility, type Reach, reachedVaults } from "./access.ts";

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
 * The abilities a new key may be given, in any non-empty mix. Writing
 * includes appending; a key that only appends reads nothing.
 */
export const KEY_ABILITIES: readonly Ability[] = ["read", "append", "write"];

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
  if (!isRecord(value)) return undefined;
  const tag = value["_tag"];
  if (tag === "Folder" || tag === "File") {
    const vault = value["vault"];
    const path = parseNotePath(typeof value["path"] === "string" ? value["path"] : "");
    return typeof vault === "string" && path._tag === "Ok"
      ? { _tag: tag, vault, path: path.value }
      : undefined;
  }
  if (tag !== "Vaults") return undefined;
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

/** The form is not one; `message` says why, in words for the owner. */
export class InvalidKeyForm {
  readonly _tag = "InvalidKeyForm";
  constructor(readonly message: string) {}
}

const invalid = (message: string): Result<never, InvalidKeyForm> =>
  err(new InvalidKeyForm(message));

/**
 * The form's JSON body: `{ name, vaults: "all" | string[], abilities,
 * reach?: "vault" | "folder" | "file", path?, expiresAt?: number | null }`.
 * A reach of a folder or a file needs exactly one vault and a note path in
 * it. The page sends the expiry as the end of the day picked, in the
 * owner's time zone, in milliseconds since the epoch. The name and the
 * vaults are checked against the account when the key is made.
 */
export const parseKeyForm = (value: unknown): Result<KeyForm, InvalidKeyForm> => {
  const incomplete = invalid("整合金鑰要有名稱、至少一個筆記庫和一種能力。");
  if (!isRecord(value)) return incomplete;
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
  if (expiresAt === undefined) return invalid("到期日要是一天的結束時間，或不設。");
  const kind = value["reach"] ?? "vault";
  if (typeof name !== "string" || !Array.isArray(abilities) || abilities.length === 0) {
    return incomplete;
  }
  const chosen = KEY_ABILITIES.filter((ability) => abilities.includes(ability));
  if (chosen.length !== new Set(abilities).size) return incomplete;
  if (kind !== "vault" && kind !== "folder" && kind !== "file") {
    return invalid("範圍是整個筆記庫、一個目錄或單一檔案。");
  }
  const form = (reach: Reach): Result<KeyForm, never> =>
    ok({ name, reach, abilities: chosen, expiresAt });
  if (vaults !== "all" && !Array.isArray(vaults)) return incomplete;
  const ids = vaults === "all" ? [] : vaults.filter((id) => typeof id === "string");
  if (vaults !== "all" && (ids.length === 0 || ids.length !== vaults.length)) return incomplete;
  if (kind === "vault") {
    return form({ _tag: "Vaults", vaults: vaults === "all" ? "all" : [...new Set(ids)] });
  }
  const [vault, ...others] = new Set(ids);
  if (vault === undefined || others.length > 0) {
    return invalid("要縮小到目錄或單一檔案，只勾一個筆記庫。");
  }
  const raw = value["path"];
  const path = parseNotePath(typeof raw === "string" ? raw.trim() : "");
  if (path._tag === "Err") return invalid("路徑要是筆記庫裡的路徑，例如 00-inbox/pebble.md。");
  return form({ _tag: kind === "folder" ? "Folder" : "File", vault, path: path.value });
};

/** A key as the routes answer it at `now`: the form's shape, with what the server adds. */
export const keyJson = (key: KeyView, now: number): Record<string, unknown> => ({
  id: key.id,
  name: key.name,
  vaults: reachedVaults(key.reach),
  ...(key.reach._tag === "Vaults"
    ? { reach: "vault" }
    : { reach: key.reach._tag === "Folder" ? "folder" : "file", path: key.reach.path }),
  abilities: key.abilities,
  createdAt: key.createdAt,
  lastUsedAt: key.lastUsedAt,
  expiresAt: key.expiresAt,
  expired: isExpired(key, now),
});
