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
  /**
   * Saves to one file by one actor: `newest` and `oldest` are the same
   * when there is one. Other entries may come between them.
   */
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

/**
 * Whether `event` makes the file at `path` another file than before, so
 * saves to it before and after are not one entry: it was created, deleted,
 * moved, or copied as a conflict copy.
 */
const changesFile = (event: ActivityEvent, path: NotePath): boolean => {
  switch (event.type) {
    case "create":
    case "delete":
      return isWithin(path, event.path);
    case "moveFile":
      return event.from === path || event.to === path;
    case "moveFolder":
      return isWithin(path, event.from) || isWithin(path, event.to);
    case "conflictCopy":
      return event.from === path;
    case "write":
    case "unsynced":
    case "resolved":
    case "imported":
      return false;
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

/**
 * `group`, the entry the change read just before was put in, with the
 * `older` change in it, or undefined when that starts an entry of its own.
 * Saves join theirs wherever they are (see `mergedActivity`), not here.
 */
const joined = <Actor>(
  group: Group<Actor>,
  older: LoggedChange<Actor>,
  same: (one: Actor, other: Actor) => boolean,
): Group<Actor> | undefined => {
  switch (group.kind) {
    case "saves":
      return undefined;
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

/**
 * The entries `group` makes, newest first. Each one's ID is where a page
 * read `before` it goes on from: merged saves', their newest save's (the
 * saves after it are known by the time they are); any other's, its oldest
 * change's.
 */
const entriesOf = <Actor>(group: Group<Actor>): MergedChange<Actor>[] => {
  switch (group.kind) {
    case "saves": {
      const { newest, oldest } = group;
      return [newest === oldest ? newest : { ...newest, since: oldest.at }];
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

/** An entry being made, whose changes may still come. */
type Slot<Actor> = { group: Group<Actor> };

/**
 * A file a save was read to, by an actor, while saves to it may still join
 * that one: `at`, the save's time; `slot`, the entry it is in, undefined
 * for an entry a page before this one read.
 */
type OpenFile<Actor> = {
  readonly path: NotePath;
  readonly actor: Actor;
  at: number;
  readonly slot: Slot<Actor> | undefined;
};

/**
 * Up to `limit` entries of the activity log from `changes`, the logged
 * changes (and reports) newest first, and whether more remain: it reads no
 * further than it needs. Saves to a file by one actor (`same`), each less
 * than `HISTORY_STEP_MS` before the next, are one entry at the newest's
 * time, with `since` when the first was, whatever else is logged between
 * them, unless something makes the file another (`changesFile`); a rename
 * is one entry with the notes it rewrote the links of; the folders made
 * for a file, a folder or a move go with it.
 *
 * A page read `before` an entry gives `newer`, what is logged at or after
 * that entry and less than `HISTORY_STEP_MS` after it, newest first: the
 * saves there tell which saves in `changes` an earlier page's entry holds,
 * so none is read twice. Entries come in the order of their newest change,
 * and a merged one only once every save in it is read, so no page splits it.
 */
export const mergedActivity = <Actor>(
  changes: Iterable<LoggedChange<Actor>>,
  limit: number,
  same: (one: Actor, other: Actor) => boolean,
  newer: Iterable<LoggedChange<Actor>> = [],
): { entries: MergedChange<Actor>[]; more: boolean } => {
  const entries: MergedChange<Actor>[] = [];
  /** The entries being made, in the order they are read in. */
  const pending: Slot<Actor>[] = [];
  /** The entry the change read last went to, which the next may join. */
  let last: Slot<Actor> | undefined;
  let open: OpenFile<Actor>[] = [];
  const openAt = (path: NotePath, actor: Actor) =>
    open.find((file) => file.path === path && same(file.actor, actor));
  /** Closes the files `event` makes others, or else notes the save it is. */
  const follow = (change: LoggedChange<Actor>, slot: Slot<Actor> | undefined) => {
    const { event } = change;
    if (!isSave(event)) {
      open = open.filter((file) => !changesFile(event, file.path));
      return;
    }
    const known = openAt(event.path, change.actor);
    if (known === undefined)
      open.push({ path: event.path, actor: change.actor, at: change.at, slot });
    else known.at = change.at;
  };
  for (const change of newer) follow(change, undefined);

  /** Whether the entry in `slot` is whole, once a change at `at` is read (undefined: none is left). */
  const done = (slot: Slot<Actor>, at: number | undefined): boolean =>
    at === undefined ||
    (slot.group.kind === "saves" ? slot.group.oldest.at - at >= HISTORY_STEP_MS : slot !== last);

  /** Moves the entries that are whole to `entries`; false once there is no room for one. */
  const flush = (at: number | undefined): boolean => {
    for (let first = pending[0]; first !== undefined && done(first, at); first = pending[0]) {
      const made = entriesOf(first.group);
      if (entries.length + made.length > limit) {
        // The rest of it goes on the next page.
        entries.push(...made.slice(0, limit - entries.length));
        return false;
      }
      entries.push(...made);
      pending.shift();
      if (first === last) last = undefined;
    }
    return pending.length === 0 || entries.length < limit;
  };

  for (const change of changes) {
    open = open.filter((file) => file.at - change.at < HISTORY_STEP_MS);
    const { event } = change;
    const known = isSave(event) ? openAt(event.path, change.actor) : undefined;
    if (known !== undefined) {
      // A save in an entry already being made, or read on a page before.
      if (known.slot?.group.kind === "saves") {
        known.slot.group = { ...known.slot.group, oldest: change };
      }
      known.at = change.at;
    } else {
      const merged = last === undefined ? undefined : joined(last.group, change, same);
      if (last !== undefined && merged !== undefined) {
        last.group = merged;
      } else {
        // A new entry: past `limit`, there is more.
        if (entries.length === limit) return { entries, more: true };
        last = { group: groupOf(change) };
        pending.push(last);
      }
      follow(change, last);
    }
    if (!flush(change.at)) return { entries, more: true };
  }
  return { entries, more: !flush(undefined) };
};
