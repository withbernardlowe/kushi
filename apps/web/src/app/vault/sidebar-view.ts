/**
 * What the sidebar shows of a vault: the note list (筆記清單) or the file
 * tree (目錄樹), kept in localStorage per vault. The first time, and without
 * storage, it is the note list.
 */
import { readSetting, writeSetting } from "../storage/local-settings.ts";

export type SidebarView = "notes" | "folders";

const storageKey = (vaultName: string) => `kushi-sidebar-view:${vaultName}`;

export const loadSidebarView = (vaultName: string): SidebarView =>
  readSetting(storageKey(vaultName)) === "folders" ? "folders" : "notes";

export const storeSidebarView = (vaultName: string, view: SidebarView): void =>
  writeSetting(storageKey(vaultName), view);
