// Reports (回報) a remote vault in this browser sends to its activity log,
// such as an import's result: each sent at once, or kept (in memory, while
// the page is open) until the server can be reached again.
import type { Report, ReportEvent, ServerVault } from "@kushi/core/sync/protocol.ts";
import { reportOf, sendReports } from "@kushi/core/sync/reports.ts";

export type ReportQueue = {
  /** Reports `event`, which happened now: sent at once, or kept until `send` gets it there. */
  readonly report: (event: ReportEvent) => void;
  /** Sends what is kept, if anything is; call it when the server is reached again. */
  readonly send: () => void;
};

export const reportQueue = (server: ServerVault, now: () => Date): ReportQueue => {
  /** The reports not sent yet, oldest first. */
  let unsent: readonly Report[] = [];
  let sending = false;
  const send = () => {
    if (sending || unsent.length === 0) return;
    sending = true;
    void (async () => {
      // Reports made while one batch is on its way go in the next.
      while (unsent.length > 0) {
        const batch = unsent;
        const left = await sendReports(server, batch);
        unsent = [...left, ...unsent.slice(batch.length)];
        if (left.length > 0) break;
      }
      sending = false;
    })();
  };
  return {
    report: (event) => {
      unsent = [...unsent, reportOf(event, now().getTime())];
      send();
    },
    send,
  };
};
