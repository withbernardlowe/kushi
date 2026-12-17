import { createContext, useContext, useSyncExternalStore } from "react";
import { panic } from "@kushi/core/lib/result/index.ts";
import type { ImportProgress } from "../shell/sync-state.ts";

/**
 * The import running in the open vault, if any: the file tree starts it
 * and tells how far it has come, the top bar's sync status shows it.
 */
export type ImportRun = {
  readonly current: () => ImportProgress | undefined;
  /** Sets how far the import has come; undefined once it is over. */
  readonly set: (progress: ImportProgress | undefined) => void;
  readonly subscribe: (listener: () => void) => () => void;
};

export const createImportRun = (): ImportRun => {
  let current: ImportProgress | undefined;
  const listeners = new Set<() => void>();
  return {
    current: () => current,
    set: (progress) => {
      current = progress;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
};

/** The vault shell provides it, for the file tree and the top bar. */
export const ImportRunContext = createContext<ImportRun | undefined>(undefined);

export const useImportRun = (): ImportRun =>
  useContext(ImportRunContext) ?? panic("useImportRun outside an open vault");

/** How far the import running now has come, kept current; undefined while none runs. */
export const useImportProgress = (): ImportProgress | undefined => {
  const run = useImportRun();
  return useSyncExternalStore(run.subscribe, run.current);
};
