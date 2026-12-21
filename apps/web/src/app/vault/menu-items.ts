import type { NotePath } from "@kushi/core/core/vault/index.ts";
import type { MenuGroup, MenuItem, MenuTarget } from "./entry-menu.tsx";
import { type NewKeyPage, OFFLINE_NEW_KEY, OFFLINE_RENAME } from "./remote-status.ts";

/** What the file tree does for the items of its menu, and what holds them back. */
export type MenuActions = {
  /** Makes a note in `folder` (the root when undefined) and opens it, to be named. */
  readonly newNote: (folder: NotePath | undefined) => void;
  /** Starts naming a new folder in `folder` (the root when undefined). */
  readonly newFolder: (folder: NotePath | undefined) => void;
  readonly rename: (path: NotePath) => void;
  readonly move: (path: NotePath) => void;
  /** Renaming and moving wait for the connection (ADR 0011). */
  readonly movingWaits: boolean;
  /** Where the vault makes integration keys; absent when it makes none. */
  readonly newKey: NewKeyPage | undefined;
};

/**
 * The groups of the file tree's menu for `target`, in their fixed order
 * (Menu in docs/design-system.md):
 *
 * - a folder: 新增筆記、新增目錄 / 改名、搬移到… / 刪除
 * - a file: 改名、搬移到… / 刪除
 * - the blank space (the root): 新增筆記、新增目錄
 * - and last, on a Kushi server, a folder's or file's integration key.
 *
 * Each item says itself whether it is off offline: renaming and moving
 * are; creating and deleting are not (ADR 0011).
 */
export const menuGroups = (target: MenuTarget, actions: MenuActions): MenuGroup[] => {
  const creating: MenuItem[] = [];
  if (target.kind !== "file") {
    const folder = target.kind === "folder" ? target.path : undefined;
    creating.push(
      { label: "新增筆記", choose: () => actions.newNote(folder) },
      { label: "新增目錄", choose: () => actions.newFolder(folder) },
    );
  }
  if (target.kind === "root") return [creating];
  const { path } = target;
  const folder = target.kind === "folder";
  const offlineRename = actions.movingWaits ? OFFLINE_RENAME : undefined;
  const editing: MenuItem[] = [
    { label: "改名", shortcut: "F2", off: offlineRename, choose: () => actions.rename(path) },
    { label: "搬移到…", off: offlineRename, choose: () => actions.move(path) },
  ];
  const deleting: MenuItem[] = [];
  const { newKey } = actions;
  const integration: MenuItem[] =
    newKey === undefined
      ? []
      : [
          {
            label: folder ? "為這個目錄建立整合金鑰…" : "為這個檔案建立整合金鑰…",
            off: newKey.offline ? OFFLINE_NEW_KEY : undefined,
            // The page opens in another tab: focus goes back to the row.
            refocus: true,
            choose: () => {
              window.open(newKey.address(path, folder), "_blank", "noopener,noreferrer");
            },
          },
        ];
  return [creating, editing, deleting, integration];
};
