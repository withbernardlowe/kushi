// Offline Access (離線存取) as this device keeps it: one setting for each
// vault on each server, so a work vault and a private one are set apart.
import type { DeviceSetting } from "./kushi-server-vault.ts";
import type { SettingStore } from "./kushi-server-source.ts";
import type { OfflineAccess } from "./remote-vault.ts";

/** Where the setting of `vault` on `server` is kept; absent for the default. */
const keyOf = (server: string, vault: string) => `kushi-offline-access ${server} ${vault}`;

/**
 * The one switch for the whole device, 離線也能打開全部筆記, that the
 * per-vault setting replaced: "on", or absent for off.
 */
const OLD_OFFLINE_ALL_KEY = "kushi-server-offline-all";

const STORED: Readonly<Record<string, OfflineAccess>> = { browser: "browser", folder: "folder" };

/** How much of `vault` on `server` this device keeps; the notes opened unless set otherwise. */
export const readOfflineAccess = (
  settings: SettingStore,
  server: string,
  vault: string,
): OfflineAccess => STORED[settings.read(keyOf(server, vault)) ?? ""] ?? "opened";

/** Sets how much of `vault` on `server` this device keeps. */
export const writeOfflineAccess = (
  settings: SettingStore,
  server: string,
  vault: string,
  access: OfflineAccess,
): void => settings.write(keyOf(server, vault), access === "opened" ? undefined : access);

/**
 * The setting of `vault` on `server`, read and written as it is used.
 * Making it for the vault opened first after the upgrade carries the old
 * device-wide switch over to that vault, then drops the switch.
 */
export const offlineAccessSetting = (
  settings: SettingStore,
  server: string,
  vault: string,
): DeviceSetting<OfflineAccess> => {
  const write = (access: OfflineAccess) => writeOfflineAccess(settings, server, vault, access);
  if (settings.read(OLD_OFFLINE_ALL_KEY) === "on") {
    if (settings.read(keyOf(server, vault)) === undefined) write("browser");
    settings.write(OLD_OFFLINE_ALL_KEY, undefined);
  }
  return { read: () => readOfflineAccess(settings, server, vault), write };
};
