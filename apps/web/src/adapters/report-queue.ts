// Reports (回報) a remote vault in this browser sends to its activity log:
// each sent at once, or kept in a store (the browser's cache, or a Local
// Copy's folder state) until the server can be reached again, so a report
// made offline survives the page loading again (離線時先在 client 排隊).
import type { ReportEvent, ServerVault } from "@kushi/core/sync/protocol.ts";
import {
  NO_REPORT_STATE,
  type ReportedUnsynced,
  reportOf,
  type ReportState,
  sendReports,
} from "@kushi/core/sync/reports.ts";

/** Where a queue keeps what it reported and has yet to send. */
export type ReportStore = {
  /**
   * Applies `change` to what is kept, keeps the result, and gives it;
   * undefined when it could not be read or kept.
   */
  readonly update: (
    change: (state: ReportState) => ReportState,
  ) => Promise<ReportState | undefined>;
};

/** A store kept in memory, starting from `initial`: for tests, and where nothing lasts anyway. */
export const memoryReportStore = (
  initial: ReportState = NO_REPORT_STATE,
): {
  readonly update: (change: (state: ReportState) => ReportState) => Promise<ReportState>;
} => {
  let state = initial;
  return {
    update: async (change) => {
      state = change(state);
      return state;
    },
  };
};

/** What a change to the queue says: the files reported as not synced from now on, and what to report. */
export type ReportChange = {
  readonly reported: readonly ReportedUnsynced[];
  readonly events: readonly ReportEvent[];
};

export type ReportQueue = {
  /** Reports `event`, which happened now: sent at once, or kept until `send` gets it there. */
  readonly report: (event: ReportEvent) => Promise<void>;
  /**
   * Changes, from the files reported as not synced now, which are, and
   * reports what `change` gives, as `report` does.
   */
  readonly update: (
    change: (reported: readonly ReportedUnsynced[]) => ReportChange,
  ) => Promise<void>;
  /** Sends what is kept, if anything is; call it when the server is reached again. */
  readonly send: () => Promise<void>;
};

/** The queue of reports to `server`, kept in `store`, each made at `now()`. */
export const reportQueue = (
  server: ServerVault,
  now: () => Date,
  store: ReportStore,
): ReportQueue => {
  /** Sends what is kept until all of it got there, or some did not. */
  const sendKept = async () => {
    for (;;) {
      const kept = await store.update((state) => state);
      if (kept === undefined || kept.unsent.length === 0) return;
      const left = new Set((await sendReports(server, kept.unsent)).map((report) => report.id));
      const gone = new Set(
        kept.unsent.flatMap((report) => (left.has(report.id) ? [] : [report.id])),
      );
      await store.update((state) => ({
        ...state,
        unsent: state.unsent.filter((report) => !gone.has(report.id)),
      }));
      if (left.size > 0) return;
    }
  };
  let sending: Promise<void> | undefined;
  /** Whether a send was asked for while one was on its way: it read what is kept too early. */
  let again = false;
  const send = (): Promise<void> => {
    if (sending !== undefined) {
      again = true;
      return sending;
    }
    sending = (async () => {
      try {
        do {
          again = false;
          await sendKept();
        } while (again);
      } finally {
        // Cleared here, not once the promise settles: a send asked for in
        // between would set `again` with nobody left to look at it.
        sending = undefined;
      }
    })();
    return sending;
  };
  const update = async (change: (reported: readonly ReportedUnsynced[]) => ReportChange) => {
    const at = now().getTime();
    await store.update((state) => {
      const { reported, events } = change(state.reported);
      return { reported, unsent: [...state.unsent, ...events.map((event) => reportOf(event, at))] };
    });
    await send();
  };
  return {
    report: (event) => update((reported) => ({ reported, events: [event] })),
    update,
    send,
  };
};
