// Sending reports (回報) to the activity log: what only a client knows. A
// client keeps the reports it could not send yet (離線時先排隊) and sends
// them again later; the server logs each ID once, so sending one twice is
// safe. The sync engine reports the files it leaves unsynced; the web
// app's offline queue and imports report through the same function.
import { isRecord } from "../lib/record/index.ts";
import { parseReport } from "./http-server-vault.ts";
import {
  type Report,
  REPORTS_MAX,
  type ReportEvent,
  type ServerVault,
  type UnsyncedReason,
} from "./protocol.ts";

/** The most reports a client keeps waiting; past it, the oldest go. */
export const UNSENT_REPORTS_MAX = 1000;

/**
 * A report of `event`, which happened at `at` (milliseconds since the
 * epoch), with an ID of its own: unique enough that no two reports to a
 * vault share one.
 */
export const reportOf = (event: ReportEvent, at: number): Report => ({
  id: `${at.toString(36)}-${Math.random().toString(36).slice(2, 12)}`,
  at,
  event,
});

/**
 * Sends `unsent` to `remote`, the oldest first, `REPORTS_MAX` at a time,
 * and gives back those it could not send, to send later: none when all
 * got there. What is waiting is at most `UNSENT_REPORTS_MAX`.
 */
export const sendReports = async (
  remote: ServerVault,
  unsent: readonly Report[],
): Promise<readonly Report[]> => {
  const waiting = unsent.slice(-UNSENT_REPORTS_MAX);
  for (let start = 0; start < waiting.length; start += REPORTS_MAX) {
    const sent = await remote.report(waiting.slice(start, start + REPORTS_MAX));
    if (sent._tag === "Err") return waiting.slice(start);
  }
  return [];
};

/** A file a client reported (回報) as not synced, and why, not yet reported resolved. */
export type ReportedUnsynced = {
  readonly path: string;
  readonly reason: UnsyncedReason["_tag"];
};

/**
 * What a client has reported to the activity log and not yet resolved, and
 * the reports it could not send yet: kept (with a folder's sync state, or
 * in the browser) so that, after a restart too, nothing is reported twice
 * and nothing made offline is lost.
 */
export type ReportState = {
  readonly reported: readonly ReportedUnsynced[];
  readonly unsent: readonly Report[];
};

/** A client that has reported nothing yet. */
export const NO_REPORT_STATE: ReportState = { reported: [], unsent: [] };

/** The report state in `value`, parsed JSON; nothing reported when it is not one. */
export const parseReportState = (value: unknown): ReportState => {
  if (!isRecord(value)) return NO_REPORT_STATE;
  const reported = Array.isArray(value["reported"])
    ? value["reported"].flatMap((entry: unknown): ReportedUnsynced[] => {
        if (!isRecord(entry) || typeof entry["path"] !== "string") return [];
        const reason = entry["reason"];
        return reason === "TooLarge" || reason === "ServerFailed" || reason === "ChangedElsewhere"
          ? [{ path: entry["path"], reason }]
          : [];
      })
    : [];
  const unsent = Array.isArray(value["unsent"])
    ? value["unsent"].flatMap((entry: unknown) => parseReport(entry) ?? [])
    : [];
  return { reported, unsent };
};
