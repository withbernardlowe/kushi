import { createContext, useContext } from "react";
import { panic } from "@kushi/core/lib/result/index.ts";

/** A check run on coming back; it handles its own failures and never rejects. */
export type ComingBackCheck = () => Promise<void>;

/**
 * Brings what Kushi shows up to date with the vault when the person comes
 * back to Kushi (the window gets focus, the tab shows again): the file tree
 * first, then the open notes, so a note found gone is off the tree by the
 * time a notice says so. Nothing watches the vault in between.
 */
export type ComingBack = {
  /**
   * Runs every check once, the tree's before the notes'. While a run is not
   * done, another is skipped rather than queued.
   */
  readonly run: () => Promise<void>;
  /** Adds a check of the file tree. Returns a function that removes it. */
  readonly checkTree: (check: ComingBackCheck) => () => void;
  /** Adds a check of an open note. Returns a function that removes it. */
  readonly checkNote: (check: ComingBackCheck) => () => void;
};

export const createComingBack = (): ComingBack => {
  const treeChecks = new Set<ComingBackCheck>();
  const noteChecks = new Set<ComingBackCheck>();
  let running = false;
  const add = (checks: Set<ComingBackCheck>) => (check: ComingBackCheck) => {
    checks.add(check);
    return () => checks.delete(check);
  };
  return {
    run: async () => {
      if (running) return undefined;
      running = true;
      const checkAll = async () => {
        await Promise.all([...treeChecks].map((check) => check()));
        await Promise.all([...noteChecks].map((check) => check()));
      };
      // A defect in a check still surfaces, but never stops later comings back.
      return checkAll().finally(() => {
        running = false;
      });
    },
    checkTree: add(treeChecks),
    checkNote: add(noteChecks),
  };
};

/** The root route provides it along with the open vault. */
export const ComingBackContext = createContext<ComingBack | undefined>(undefined);

export const useComingBack = (): ComingBack =>
  useContext(ComingBackContext) ?? panic("useComingBack outside an open vault");
