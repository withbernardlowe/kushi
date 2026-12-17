/**
 * Which folders of a vault are open in the file tree, kept in localStorage
 * per vault so the tree looks the same the next time the vault is opened.
 * Without storage the tree still opens and closes; it is only not remembered.
 */
import { readJsonSetting, writeSetting } from "../storage/local-settings.ts";

const storageKey = (vaultName: string) => `kushi-expanded-folders:${vaultName}`;

const isPathList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** The folders stored as open for the vault, or none (the first time: all closed). */
export const loadExpandedFolders = (vaultName: string): ReadonlySet<string> => {
  const stored = readJsonSetting(storageKey(vaultName));
  return new Set(isPathList(stored) ? stored : []);
};

export const storeExpandedFolders = (vaultName: string, folders: ReadonlySet<string>): void =>
  writeSetting(storageKey(vaultName), JSON.stringify([...folders]));
