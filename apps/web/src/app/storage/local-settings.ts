/**
 * The viewer's settings kept in localStorage. Storage can be unavailable
 * (site data blocked, quota full); a setting is then only not remembered
 * across loads, so neither reading nor writing one fails.
 */
import { match, tryCatch } from "@kushi/core/lib/result/index.ts";

/** localStorage threw: site data is blocked, or the quota is full. */
class StorageUnavailable {
  readonly _tag = "StorageUnavailable";
  constructor(readonly cause: unknown) {}
}

/** The setting stored under `key`; undefined when there is none or storage is unavailable. */
export const readSetting = (key: string): string | undefined =>
  match(
    tryCatch(
      () => localStorage.getItem(key) ?? undefined,
      (cause) => new StorageUnavailable(cause),
    ),
    {
      Ok: ({ value }) => value,
      Err: () => undefined,
    },
  );

/** What was stored is not JSON: not written by Kushi, or by an older version of it. */
class NotJson {
  readonly _tag = "NotJson";
  constructor(readonly cause: unknown) {}
}

/**
 * The setting stored under `key`, parsed as JSON; undefined when there is
 * none, storage is unavailable, or it is not JSON.
 */
export const readJsonSetting = (key: string): unknown => {
  const stored = readSetting(key);
  if (stored === undefined) return undefined;
  return match(
    tryCatch(
      (): unknown => JSON.parse(stored),
      (cause) => new NotJson(cause),
    ),
    {
      Ok: ({ value }) => value,
      Err: () => undefined,
    },
  );
};

/** Stores `value` under `key`, or removes the setting when it is undefined. */
export const writeSetting = (key: string, value: string | undefined): void => {
  tryCatch(
    () => (value === undefined ? localStorage.removeItem(key) : localStorage.setItem(key, value)),
    (cause) => new StorageUnavailable(cause),
  );
};
