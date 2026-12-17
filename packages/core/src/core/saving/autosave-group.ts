import type { Autosave } from "./autosave.ts";

/** One note's autosave in a group. */
export type TrackedAutosave = {
  /** Writes the note's changes now (再試一次); a closed note leaves the group once they are in. */
  readonly flush: () => Promise<void>;
  /**
   * The note is closed: writes what is left now. It leaves the group as
   * soon as nothing is left to write, now or at a later flush.
   */
  readonly close: () => Promise<void>;
  /**
   * The note's changes are thrown away (關閉 on a note deleted outside
   * Kushi): it leaves the group now, written or not. Its own writes must
   * stop too; the group only stops waiting for them.
   */
  readonly drop: () => void;
};

/**
 * The autosaves of every note open in one vault, so the moments that touch
 * them all (the page hidden, leaving the page, switching vaults) can flush
 * or check them together. A closed note whose change could not be written
 * stays in the group until it is.
 */
export type AutosaveGroup = {
  /** Adds a note's autosave. */
  readonly track: (autosave: Autosave) => TrackedAutosave;
  /** Writes every change not yet written, in every note; resolves once every write has ended. */
  readonly flush: () => Promise<void>;
  /** Whether any note has a change not yet written. */
  readonly pending: () => boolean;
};

export const createAutosaveGroup = (): AutosaveGroup => {
  /** Each autosave, and whether its note is closed. */
  const autosaves = new Map<Autosave, { closed: boolean }>();

  const flushOne = async (autosave: Autosave) => {
    await autosave.flush();
    if (autosaves.get(autosave)?.closed === true && !autosave.pending()) {
      autosaves.delete(autosave);
    }
  };

  return {
    track: (autosave) => {
      const entry = { closed: false };
      autosaves.set(autosave, entry);
      return {
        flush: () => flushOne(autosave),
        close: () => {
          entry.closed = true;
          return flushOne(autosave);
        },
        drop: () => {
          autosaves.delete(autosave);
        },
      };
    },
    flush: async () => {
      await Promise.all([...autosaves.keys()].map(flushOne));
    },
    pending: () => [...autosaves.keys()].some((autosave) => autosave.pending()),
  };
};
