import { createContext, useContext, useEffect, useSyncExternalStore } from "react";
import { panic } from "@kushi/core/lib/result/index.ts";
import type { ImportProgress } from "../shell/sync-state.ts";

/**
 * The import running in the open vault, if any: a drop on the sidebar
 * starts it and tells how far it has come, the top bar's sync status shows it.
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

/** The vault shell provides it, for the sidebar and the top bar. */
export const ImportRunContext = createContext<ImportRun | undefined>(undefined);

export const useImportRun = (): ImportRun =>
  useContext(ImportRunContext) ?? panic("useImportRun outside an open vault");

/** How far the import running now has come, kept current; undefined while none runs. */
export const useImportProgress = (): ImportProgress | undefined => {
  const run = useImportRun();
  return useSyncExternalStore(run.subscribe, run.current);
};

/**
 * Has the browser confirm leaving (reloading, closing the tab) while `run`
 * is importing: what was dropped lives only in this page, so leaving stops
 * the import halfway, to be dropped again.
 */
export const useConfirmLeavingWhileImporting = (run: ImportRun): void => {
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (run.current() !== undefined) event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [run]);
};
