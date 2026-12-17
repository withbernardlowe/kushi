/**
 * The open vault's recent notes (最近打開的筆記), kept in localStorage per
 * vault so they are there the next time the vault is opened; never in the
 * vault itself. Without storage they are only not remembered across loads.
 */
import { createContext, useContext } from "react";
import type { VaultFiles } from "@kushi/core/core/links/index.ts";
import {
  keptListed,
  movedNotes,
  openedNote,
  parseRecentNotes,
  type RecentNotes,
} from "@kushi/core/core/recent-notes/index.ts";
import type { NotePath } from "@kushi/core/core/vault/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import { readJsonSetting, writeSetting } from "../storage/local-settings.ts";

/**
 * Keyed by the vault's folder name, as the expanded folders are: Kushi
 * keeps no other identity for a vault, so two vaults in folders of the same
 * name share their recent notes (each list drops what its vault lacks).
 */
const storageKey = (vaultName: string) => `kushi-recent-notes:${vaultName}`;

const load = (vaultName: string): RecentNotes =>
  parseRecentNotes(readJsonSetting(storageKey(vaultName)));

export type RecentNotesStore = {
  /** The recent notes now, the one opened last first. */
  readonly list: () => RecentNotes;
  /** The note at `path` was opened: the route changed to it. */
  readonly opened: (path: NotePath) => void;
  /** Kushi moved or renamed files, each from a path to another. */
  readonly moved: (moves: ReadonlyMap<NotePath, NotePath>) => void;
  /** The vault was listed again: notes no longer in it go. */
  readonly listed: (files: VaultFiles) => void;
};

export const createRecentNotes = (vaultName: string): RecentNotesStore => {
  let recent = load(vaultName);
  const update = (next: RecentNotes) => {
    recent = next;
    writeSetting(storageKey(vaultName), JSON.stringify(recent));
  };
  return {
    list: () => recent,
    opened: (path) => update(openedNote(recent, path)),
    moved: (moves) => update(movedNotes(recent, moves)),
    listed: (files) => update(keptListed(recent, new Set(files.targets.map(({ path }) => path)))),
  };
};

/** The root route provides it along with the open vault. */
export const RecentNotesContext = createContext<RecentNotesStore | undefined>(undefined);

export const useRecentNotes = (): RecentNotesStore =>
  useContext(RecentNotesContext) ?? panic("useRecentNotes outside an open vault");
