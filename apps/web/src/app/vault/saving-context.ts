import { createContext, useContext } from "react";
import type { AutosaveGroup, Clock } from "@kushi/core/core/saving/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import type { OpenNotes } from "./open-notes.ts";

/**
 * How notes in the open vault are saved: the vault's autosaves, the clock
 * they wait on, and the notes open in an editor.
 */
export type Saving = {
  readonly autosaves: AutosaveGroup;
  readonly clock: Clock;
  readonly openNotes: OpenNotes;
};

/** The root route provides it along with the open vault. */
export const SavingContext = createContext<Saving | undefined>(undefined);

export const useSaving = (): Saving =>
  useContext(SavingContext) ?? panic("useSaving outside an open vault");
