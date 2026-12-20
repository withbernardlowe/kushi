// The activity log (活動紀錄) as a server keeps it: not a log of its own,
// but the change log, each change with who made it and when (ADR 0016).
// Both the memory server and the Worker turn a logged change into an
// entry here, so the two read alike.
import { unreachable } from "../lib/result/index.ts";
import type { ActivityEvent, ChangeEvent } from "./protocol.ts";

/**
 * What the change `event` was, as the activity log tells it. A `delete`
 * does not say whether a file or a folder went: `deleted` does, as the
 * server knew when it logged it.
 */
export const activityEventOf = (
  event: ChangeEvent,
  deleted: "file" | "folder" = "file",
): ActivityEvent => {
  switch (event.type) {
    case "create":
      return event.conflictOf === undefined
        ? { type: "create", kind: event.entry.kind, path: event.entry.path }
        : { type: "conflictCopy", path: event.entry.path, from: event.conflictOf };
    case "write":
      return { type: "write", path: event.path, reason: event.reason };
    case "delete":
      return { type: "delete", kind: deleted, path: event.path };
    case "moveFile":
    case "moveFolder":
      return { type: event.type, from: event.from, to: event.to };
    default:
      return unreachable(event);
  }
};

/**
 * Whether `event` is a problem (問題), which "只看問題" keeps: something the
 * user may have to deal with. A conflict copy is one; the reports clients
 * send (#236) add theirs here.
 */
export const isProblem = (event: ActivityEvent): boolean => event.type === "conflictCopy";
