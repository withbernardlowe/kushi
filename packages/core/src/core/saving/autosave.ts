/** Where time comes from: real timers in the app, a manual clock in tests. */
export type Clock = {
  /** Runs `run` once `ms` have passed. Returns a function that cancels it. */
  readonly after: (ms: number, run: () => void) => () => void;
  /** The time now; conflict copies are named after it, in local time. */
  readonly now: () => Date;
};

/** How long after the last change autosave writes. */
export const AUTOSAVE_DELAY_MS = 1000;

/**
 * When to write one note. It does not decide what to write or whether a
 * write is needed beyond "something changed": `write` does (see `saveNote`).
 */
export type Autosave = {
  /** The text changed: write once no change has come for `AUTOSAVE_DELAY_MS`. */
  readonly changed: () => void;
  /**
   * Writes now any change not yet written, for the moments that cannot
   * wait: switching notes, the page hidden, switching vaults. Resolves once
   * every write has ended, the one in progress included.
   */
  readonly flush: () => Promise<void>;
  /** Whether a change is not written yet, or being written. */
  readonly pending: () => boolean;
};

/**
 * Schedules the writes of one note. Writes never overlap: a write due while
 * another runs starts when that one ends. With no change, nothing is written.
 * `write` should not reject: it handles its own failures and reports
 * whether the changes went in, so changes that did not stay pending.
 */
export const createAutosave = (options: {
  readonly clock: Clock;
  /** Writes the note; resolves to whether its changes are now in the file. */
  readonly write: () => Promise<boolean>;
}): Autosave => {
  const { clock, write } = options;
  /** A change came since the last write started. */
  let changed = false;
  /** A write came due while another ran. */
  let due = false;
  let writing: Promise<void> | undefined;
  let cancelWait: (() => void) | undefined;

  const startWrite = () => {
    changed = false;
    writing = write().then((written) => {
      writing = undefined;
      // Not written (changed outside Kushi, a failed write): still pending, tried again later.
      if (!written) changed = true;
      if (due) {
        due = false;
        if (changed) startWrite();
      }
    });
  };

  /** The wait is over: write now, or right after the write in progress. */
  const writeNow = () => {
    cancelWait?.();
    cancelWait = undefined;
    if (writing !== undefined) due = true;
    else if (changed) startWrite();
  };

  /** Resolves once no write runs; a write that ends may start the next. */
  const settled = async (): Promise<void> => {
    if (writing === undefined) return;
    await writing;
    await settled();
  };

  return {
    changed: () => {
      changed = true;
      cancelWait?.();
      cancelWait = clock.after(AUTOSAVE_DELAY_MS, writeNow);
    },
    flush: async () => {
      writeNow();
      await settled();
    },
    pending: () => changed || writing !== undefined,
  };
};
