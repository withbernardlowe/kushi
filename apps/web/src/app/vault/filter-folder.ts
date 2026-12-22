/**
 * The filter folder (篩選目錄) the note list is narrowed to. The folder last
 * chosen is kept in localStorage per vault. The first time, and without
 * storage, it is the whole vault (全部); without storage it is only not
 * remembered.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  foldersTo,
  movedAlong,
  type NotePath,
  parseNotePath,
} from "@kushi/core/core/vault/index.ts";
import { match } from "@kushi/core/lib/result/index.ts";
import { readSetting, writeSetting } from "../storage/local-settings.ts";
import { useVaultListing } from "./vault-listing.ts";

const storageKey = (vaultName: string) => `kushi-filter-folder:${vaultName}`;

const loadFilterFolder = (vaultName: string): NotePath | undefined =>
  match(parseNotePath(readSetting(storageKey(vaultName)) ?? ""), {
    Ok: ({ value }): NotePath | undefined => value,
    Err: () => undefined,
  });

/** `folder` if it is in `folders`, else the closest folder above it that is; undefined when none is. */
const closestIn = (folders: readonly NotePath[], folder: NotePath): NotePath | undefined =>
  foldersTo(folder).findLast((path) => folders.includes(path));

type Filter = {
  /**
   * The folder last chosen, under the path Kushi's own moves took it to;
   * this is what is remembered. A listing may lack it only for now: one made
   * while a move runs, or of a vault kept offline that is not wholly
   * downloaded while its server cannot be reached. So each listing is
   * checked against it and not against what the last one fell back to.
   */
  readonly chosen: NotePath | undefined;
  /** The filter folder: `chosen`, or what it fell back to as the vault was last listed. */
  readonly filterFolder: NotePath | undefined;
  /** The folders of the listing last checked. */
  readonly checked: readonly NotePath[] | undefined;
};

/** The filter folder, and what changes it. */
export type FilterFolder = {
  /** Undefined for the whole vault. */
  readonly filterFolder: NotePath | undefined;
  readonly choose: (folder: NotePath | undefined) => void;
  /** Kushi moved or renamed the folder `from` to `to`: the filter folder follows, if it is in there. */
  readonly followMove: (from: NotePath, to: NotePath) => void;
};

/**
 * The filter folder of the open vault, kept outside the note list so that
 * it follows moves while the file tree shows too. Once a listing no longer
 * holds it (deleted, or moved outside Kushi), it falls back to the closest
 * folder above it still there; until one succeeds it stays as remembered.
 * What it fell back to is not remembered: the vault opened again falls
 * back again, or finds the chosen folder there.
 */
export const useFilterFolder = (vaultName: string): FilterFolder => {
  const listing = useVaultListing();
  const folders = useSyncExternalStore(listing.subscribe, listing.folders);
  const [filter, setFilter] = useState((): Filter => {
    const stored = loadFilterFolder(vaultName);
    return { chosen: stored, filterFolder: stored, checked: undefined };
  });
  const { chosen, filterFolder } = filter;
  if (folders !== undefined && folders !== filter.checked) {
    setFilter({
      chosen,
      filterFolder: chosen === undefined ? undefined : closestIn(folders, chosen),
      checked: folders,
    });
  }
  useEffect(() => writeSetting(storageKey(vaultName), chosen), [vaultName, chosen]);

  return {
    filterFolder,
    choose: (folder) => setFilter((last) => ({ ...last, chosen: folder, filterFolder: folder })),
    followMove: (from, to) => {
      const follow = (folder: NotePath | undefined) =>
        folder === undefined ? undefined : movedAlong(folder, from, to);
      setFilter((last) => ({
        ...last,
        chosen: follow(last.chosen),
        filterFolder: follow(last.filterFolder),
      }));
    },
  };
};
