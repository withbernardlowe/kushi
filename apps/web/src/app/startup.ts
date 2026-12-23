// How long starting the app took (診斷紀錄), told as one event once it is
// over. Everything here only notes the time: nothing waits for it.
import type { Recorder } from "@kushi/core/sync/diagnostics/index.ts";

/** What the start of the app comes to, told as it happens; only the first start of the page counts. */
export type Startup = {
  /** The app has no vault to open by itself: it shows the vault list. */
  readonly listShown: () => void;
  /** The vault is open; `note` is the note the address names, as in the address, if any. */
  readonly vaultOpened: (note: string | undefined) => void;
  /** The vault's files were listed, or could not be. */
  readonly listed: (done: boolean) => void;
  /** The note at the address `note` is being opened. */
  readonly noteOpening: (note: string) => void;
  /** The note being opened can be typed in, or could not be opened. */
  readonly noteShown: (done: boolean) => void;
};

/** Made as the app's code runs. `elapsed` counts from when the page began to load, in milliseconds. */
export const createStartup = (
  recorder: Recorder,
  elapsed: () => number = () => performance.now(),
): Startup => {
  const code = elapsed();
  let over = false;
  let opened: { readonly at: number; readonly note: string | undefined } | undefined;
  type End = { readonly at: number; readonly done: boolean };
  let list: End | undefined;
  let note: End | undefined;

  const end = (
    outcome: "ready" | "vault-list" | "left" | "list-failed" | "note-failed",
    at: number,
  ) => {
    over = true;
    const vaultAt = opened?.at ?? at;
    recorder.record({
      _tag: "AppStarted",
      outcome,
      durationMs: Math.round(at),
      steps: {
        code: Math.round(code),
        vault: Math.round(vaultAt - code),
        ...(list === undefined ? {} : { list: Math.round(list.at - vaultAt) }),
        ...(note === undefined ? {} : { note: Math.round(note.at - vaultAt) }),
      },
    });
  };

  /** Ends once all there is to wait for is there. */
  const settle = () => {
    if (opened === undefined || list === undefined) return;
    if (opened.note !== undefined && note === undefined) return;
    const outcome = note?.done === false ? "note-failed" : list.done ? "ready" : "list-failed";
    end(outcome, (note ?? list).at);
  };

  return {
    listShown: () => {
      if (!over && opened === undefined) end("vault-list", elapsed());
    },
    vaultOpened: (named) => {
      if (!over) opened ??= { at: elapsed(), note: named };
    },
    listed: (done) => {
      if (over || opened === undefined) return;
      list ??= { at: elapsed(), done };
      settle();
    },
    noteOpening: (named) => {
      if (over || opened?.note === undefined || note !== undefined) return;
      if (named !== opened.note) end("left", elapsed());
    },
    noteShown: (done) => {
      if (over || opened?.note === undefined) return;
      note ??= { at: elapsed(), done };
      settle();
    },
  };
};
