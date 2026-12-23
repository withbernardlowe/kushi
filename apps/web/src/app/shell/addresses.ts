/** What the address names, for what is outside the routes' own pages: a note, or a folder. */
import { useMatch } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";
import {
  foldersTo,
  movedAlong,
  type NotePath,
  parseNotePath,
} from "@kushi/core/core/vault/index.ts";
import { match } from "@kushi/core/lib/result/index.ts";
import { useVaultListing } from "../vault/vault-listing.ts";

/** The path the address `/n/<path>` names, if any: a note's, or another file's. */
export const useFileAddress = (): NotePath | undefined => {
  const raw = useMatch({
    from: "/n/$",
    shouldThrow: false,
    select: ({ params: { _splat: path = "" } }) => path,
  });
  return match(parseNotePath(raw ?? ""), {
    Ok: ({ value }): NotePath | undefined => value,
    Err: () => undefined,
  });
};

/** The folder the address `/f/<path>` names (目錄頁, docs/design-system.md). */
export type FolderAddress =
  /** The root when `folder` is undefined. Until the vault is listed, any folder is taken to be there. */
  | { readonly _tag: "There"; readonly folder: NotePath | undefined }
  /** The vault has no such folder; `above` is the closest one above it there is, the root when undefined. */
  | { readonly _tag: "Gone"; readonly above: NotePath | undefined };

/** A folder Kushi moved or renamed. */
export type FolderMoved = { readonly from: NotePath; readonly to: NotePath };

/**
 * The folder the address names, or undefined at any other address. A folder
 * no longer there that Kushi moved (`moved`, the last move) is found where it
 * is now, from the very listing that no longer has it at its old path.
 */
export const useFolderAddress = (moved?: FolderMoved): FolderAddress | undefined => {
  const listing = useVaultListing();
  const folders = useSyncExternalStore(listing.subscribe, listing.folders);
  const raw = useMatch({
    from: "/f/$",
    shouldThrow: false,
    select: ({ params: { _splat: path = "" } }) => path,
  });
  if (raw === undefined) return undefined;
  if (raw === "") return { _tag: "There", folder: undefined };
  return match(parseNotePath(raw), {
    Ok: ({ value: folder }): FolderAddress => {
      if (folders === undefined || folders.includes(folder)) return { _tag: "There", folder };
      const now = moved === undefined ? folder : movedAlong(folder, moved.from, moved.to);
      if (folders.includes(now)) return { _tag: "There", folder: now };
      return { _tag: "Gone", above: foldersTo(folder).findLast((path) => folders.includes(path)) };
    },
    Err: () => ({ _tag: "Gone", above: undefined }),
  });
};
