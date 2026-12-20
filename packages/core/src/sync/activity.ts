// The activity log (活動紀錄) as a server keeps it: not a log of its own,
// but the change log, each change with who made it and when (ADR 0016).
// Both the memory server and the Worker turn a logged change into an
// entry here, so the two read alike.
import { unreachable } from "../lib/result/index.ts";
import { isWithin, type NotePath } from "../core/vault/note-path.ts";
import { HISTORY_STEP_MS } from "./history.ts";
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
 * user may have to deal with. A conflict copy is one, and so is a file
 * reported as not synced; its resolution is not.
 */
export const isProblem = (event: ActivityEvent): boolean => {
  switch (event.type) {
    case "conflictCopy":
    case "unsynced":
      return true;
    case "imported":
      return event.notImported > 0;
    case "create":
    case "write":
    case "delete":
    case "moveFile":
    case "moveFolder":
    case "resolved":
      return false;
    default:
      return unreachable(event);
  }
};

/**
 * Where an entry of the activity log stands among the others: when it
 * happened, which log holds it (the change log, or the reports clients
 * sent), and its place in that log. The log reads newest first by `at`,
 * then a report before a change, then the one logged last first.
 */
export type ActivityPlace = {
  readonly at: number;
  readonly log: "change" | "report";
  readonly seq: number;
};

/** The ID of the entry at `place`: what `activityPlace` reads back. */
export const activityId = ({ at, log, seq }: ActivityPlace): string =>
  `${at}${log === "change" ? "c" : "r"}${seq}`;

/** The place an ID `activityId` made stands for; undefined when it is not one. */
export const activityPlace = (id: string): ActivityPlace | undefined => {
  const parts = /^(\d+)([cr])(\d+)$/.exec(id);
  if (parts?.[1] === undefined || parts[2] === undefined || parts[3] === undefined)
    return undefined;
  const at = Number(parts[1]);
  const seq = Number(parts[3]);
  if (!Number.isSafeInteger(at) || !Number.isSafeInteger(seq)) return undefined;
  return { at, log: parts[2] === "c" ? "change" : "report", seq };
};

/** Whether the entry at `one` reads after the entry at `other`: it is older. */
export const isOlder = (one: ActivityPlace, other: ActivityPlace): boolean =>
  one.at !== other.at
    ? one.at < other.at
    : one.log !== other.log
      ? one.log === "change"
      : one.seq < other.seq;

/**
 * The logged `changes` and `reports`, each newest first, as one, newest
 * first (see `ActivityPlace`): it reads each no further than it is asked to.
 */
export function* newestFirst<Actor>(
  changes: Iterable<LoggedChange<Actor>>,
  reports: Iterable<LoggedChange<Actor>>,
): Generator<LoggedChange<Actor>> {
  const fromChanges = changes[Symbol.iterator]();
  const fromReports = reports[Symbol.iterator]();
  let change = fromChanges.next();
  let report = fromReports.next();
  while (!change.done || !report.done) {
    if (!change.done && (report.done === true || change.value.at > report.value.at)) {
      yield change.value;
      change = fromChanges.next();
    } else if (!report.done) {
      yield report.value;
      report = fromReports.next();
    }
  }
}

/** A change as a server logged it, by `actor` as the server keeps who made it. */
export type LoggedChange<Actor> = {
  readonly id: string;
  readonly at: number;
  readonly actor: Actor;
  readonly event: ActivityEvent;
};

/** An entry of the activity log before its actor is named: see `ActivityEntry`. */
export type MergedChange<Actor> = LoggedChange<Actor> & { readonly since?: number };

/** The changes one entry is being made of while the log is read, newest first. */
type Group<Actor> =
  /** Saves to one file: `newest` and `oldest` are the same when there is one. */
  | {
      readonly kind: "saves";
      readonly newest: LoggedChange<Actor>;
      readonly oldest: LoggedChange<Actor>;
    }
  /** Notes a rename rewrote the links of, waiting for the rename logged before them. */
  | { readonly kind: "rewrites"; readonly changes: readonly LoggedChange<Actor>[] }
  /** Any other change, with the folders made for it, logged before it; `id` is the oldest one's. */
  | { readonly kind: "made"; readonly change: LoggedChange<Actor>; readonly id: string };

/** Where a change puts what it makes, so the folders made for it go with it. */
const madeAt = (event: ActivityEvent): NotePath | undefined => {
  switch (event.type) {
    case "create":
      return event.path;
    case "moveFile":
    case "moveFolder":
      return event.to;
    case "write":
    case "delete":
    // A conflict copy and a report stand alone.
    case "conflictCopy":
    case "unsynced":
    case "resolved":
    case "imported":
      return undefined;
    default:
      return unreachable(event);
  }
};

const isSave = (event: ActivityEvent): event is ActivityEvent & { type: "write" } =>
  event.type === "write" && event.reason === "edit";

const isRewrite = (event: ActivityEvent): event is ActivityEvent & { type: "write" } =>
  event.type === "write" && event.reason === "renameLinks";

const groupOf = <Actor>(change: LoggedChange<Actor>): Group<Actor> => {
  if (isSave(change.event)) return { kind: "saves", newest: change, oldest: change };
  if (isRewrite(change.event)) return { kind: "rewrites", changes: [change] };
  return { kind: "made", change, id: change.id };
};

/** `group` with the `older` change in it, or undefined when it starts an entry of its own. */
const joined = <Actor>(
  group: Group<Actor>,
  older: LoggedChange<Actor>,
  same: (one: Actor, other: Actor) => boolean,
): Group<Actor> | undefined => {
  switch (group.kind) {
    case "saves": {
      const { oldest } = group;
      return isSave(older.event) &&
        oldest.event.type === "write" &&
        older.event.path === oldest.event.path &&
        same(older.actor, oldest.actor) &&
        oldest.at - older.at < HISTORY_STEP_MS
        ? { kind: "saves", newest: group.newest, oldest: older }
        : undefined;
    }
    case "rewrites": {
      const first = group.changes[0];
      if (first === undefined || !same(older.actor, first.actor)) return undefined;
      if (isRewrite(older.event)) return { kind: "rewrites", changes: [...group.changes, older] };
      if (older.event.type !== "moveFile" && older.event.type !== "moveFolder") return undefined;
      const rewritten = group.changes
        .flatMap(({ event }) => (event.type === "write" ? [event.path] : []))
        .toSorted();
      const event = { ...older.event, rewritten };
      return { kind: "made", change: { ...older, event }, id: older.id };
    }
    case "made": {
      const { change } = group;
      const at = madeAt(change.event);
      return older.event.type === "create" &&
        older.event.kind === "folder" &&
        at !== undefined &&
        at !== older.event.path &&
        isWithin(at, older.event.path) &&
        older.at === change.at &&
        same(older.actor, change.actor)
        ? { ...group, id: older.id }
        : undefined;
    }
    default:
      return unreachable(group);
  }
};

/** The entries `group` makes, newest first. */
const entriesOf = <Actor>(group: Group<Actor>): MergedChange<Actor>[] => {
  switch (group.kind) {
    case "saves": {
      const { newest, oldest } = group;
      const entry = { ...newest, id: oldest.id };
      return [newest === oldest ? entry : { ...entry, since: oldest.at }];
    }
    case "rewrites":
      // Its rename is gone (cleaned away first, being older): each tells itself.
      return [...group.changes];
    case "made":
      return [{ ...group.change, id: group.id }];
    default:
      return unreachable(group);
  }
};

/**
 * Up to `limit` entries of the activity log from `changes`, the logged
 * changes newest first, and whether more remain: it reads no further than
 * it needs. Saves to a file by one actor (`same`), each less than
 * `HISTORY_STEP_MS` after the last, are one entry, with `since` when the
 * first was; a rename is one entry with the notes it rewrote the links
 * of; the folders made for a file, a folder or a move go with it. Each
 * entry's ID is its oldest change's, so a page read `before` it goes on
 * with the change logged before that.
 */
export const mergedActivity = <Actor>(
  changes: Iterable<LoggedChange<Actor>>,
  limit: number,
  same: (one: Actor, other: Actor) => boolean,
): { entries: MergedChange<Actor>[]; more: boolean } => {
  const entries: MergedChange<Actor>[] = [];
  let group: Group<Actor> | undefined;
  for (const change of changes) {
    const merged = group === undefined ? undefined : joined(group, change, same);
    if (merged !== undefined) {
      group = merged;
      continue;
    }
    if (group !== undefined) {
      for (const entry of entriesOf(group)) {
        if (entries.length === limit) return { entries, more: true };
        entries.push(entry);
      }
      if (entries.length === limit) return { entries, more: true };
    }
    group = groupOf(change);
  }
  const last = group === undefined ? [] : entriesOf(group);
  for (const [index, entry] of last.entries()) {
    if (entries.length === limit) return { entries, more: index < last.length };
    entries.push(entry);
  }
  return { entries, more: false };
};
