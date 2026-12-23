// A diagnostic event (診斷紀錄 holds them): one thing Kushi did, how long it
// took and how it ended. The kinds are a union by `_tag`, derived from the
// fields each kind lists in ./kinds. As recorded, an event may hold paths and
// stays on the device; `sentEvent` turns it into what may leave it.
import { isRecord } from "../../lib/record/index.ts";
import { type DiagnosticId, type Field, field, type OptionalField } from "./field.ts";
import { KINDS } from "./kinds/index.ts";
import type { PathKey } from "./path-token.ts";

type Kinds = typeof KINDS;
/** The kinds of event there are. */
export type EventTag = keyof Kinds;

type Recorded<F> = F extends Field<infer Value, infer _Sent> ? Value : never;
type Sent<F> = F extends Field<infer _Value, infer SentValue> ? SentValue : never;
type OptionalNames<Fields> = {
  [Name in keyof Fields]: Fields[Name] extends OptionalField<infer _V, infer _S> ? Name : never;
}[keyof Fields];

/** The fields an event of the kind `Tag` has of its own. */
export type FieldsOf<Tag extends EventTag> = {
  readonly [Name in Exclude<keyof Kinds[Tag], OptionalNames<Kinds[Tag]>>]: Recorded<
    Kinds[Tag][Name]
  >;
} & {
  readonly [Name in OptionalNames<Kinds[Tag]>]?: Recorded<Kinds[Tag][Name]> | undefined;
};

/** What any event may be about, beside its own fields. */
export type About = {
  /** The vault's ID, never its name. */
  readonly vault?: DiagnosticId | undefined;
  /** The operation it is part of: what a device and the server do for it share the ID. */
  readonly operation?: DiagnosticId | undefined;
};

/** An event as the code hands it to a recorder, which adds the rest of its envelope. */
export type NewEvent<Tag extends EventTag = EventTag> = {
  [T in Tag]: { readonly _tag: T } & About & FieldsOf<T>;
}[Tag];

/** Where the code that records runs. */
export const ENVIRONMENTS = ["production", "preview", "development"] as const;

/** Where events come from: the same for all that one recorder records, or nearly. */
export type EventOrigin = {
  readonly source: "app" | "cli" | "server";
  readonly environment: (typeof ENVIRONMENTS)[number];
  /** The commit of the code that ran, when it is known. */
  readonly commit?: DiagnosticId | undefined;
  /** The device (裝置) it ran on; the server has none. */
  readonly device?: DiagnosticId | undefined;
  /** In the app: whether it was online, and whether its tab was in front. */
  readonly online?: boolean | undefined;
  readonly visible?: boolean | undefined;
};

/** What every event has, whatever its kind. */
export type Envelope = About &
  EventOrigin & {
    /** Its own ID: an event sent twice is still one. */
    readonly id: DiagnosticId;
    /**
     * When it happened, in milliseconds since the epoch on the clock of where
     * it did. An operation's is its end.
     */
    readonly at: number;
    /** In the server's log: the device's clock as it sent the event, and the server's as it came. */
    readonly sentAt?: number | undefined;
    readonly receivedAt?: number | undefined;
  };

/**
 * An event as kept on the device. Read back, it may have been recorded by
 * another version, so any of its own fields may be missing.
 */
export type DiagnosticEvent<Tag extends EventTag = EventTag> = {
  [T in Tag]: { readonly _tag: T } & Envelope & Partial<FieldsOf<T>>;
}[Tag];

/** An event as it leaves the device: paths are tokens. Any of its own fields may be missing. */
export type SentEvent<Tag extends EventTag = EventTag> = {
  [T in Tag]: { readonly _tag: T } & Envelope & {
      readonly [Name in keyof Kinds[T]]?: Sent<Kinds[T][Name]> | undefined;
    };
}[Tag];

const ENVELOPE = {
  id: field.id,
  at: field.number,
  source: field.oneOf(["app", "cli", "server"]),
  environment: field.oneOf(ENVIRONMENTS),
  commit: field.id,
  device: field.id,
  vault: field.id,
  operation: field.id,
  online: field.boolean,
  visible: field.boolean,
  sentAt: field.number,
  receivedAt: field.number,
} satisfies { readonly [Name in keyof Envelope]-?: unknown };
const REQUIRED = ["id", "at", "source", "environment"] as const;

const isEventTag = (raw: unknown): raw is EventTag =>
  typeof raw === "string" && Object.hasOwn(KINDS, raw);

const fieldsOf = (tag: EventTag): Readonly<Record<string, Field<unknown>>> => KINDS[tag];

/**
 * The envelope and the fields of `raw`, each through `read`; what `read`
 * gives undefined for, and what the kind has no field for, is left out.
 * Undefined when `raw` is not an event of a known kind.
 */
const readEvent = (
  raw: unknown,
  read: (field: Field<unknown>, value: unknown) => unknown,
): Record<string, unknown> | undefined => {
  if (!isRecord(raw) || !isEventTag(raw["_tag"])) return undefined;
  const event: Record<string, unknown> = { _tag: raw["_tag"] };
  for (const [name, each] of Object.entries({ ...fieldsOf(raw["_tag"]), ...ENVELOPE })) {
    const value = read(each, raw[name]);
    if (value !== undefined) event[name] = value;
  }
  return REQUIRED.every((name) => event[name] !== undefined) ? event : undefined;
};

/** An event kept on the device, as JSON gives it back; undefined when it is not one of a known kind. */
export function parseDiagnosticEvent(raw: unknown): DiagnosticEvent | undefined;
export function parseDiagnosticEvent(raw: unknown): unknown {
  return readEvent(raw, (each, value) => each.parse(value));
}

/** An event sent, as JSON gives it back; undefined when it is not one of a known kind. */
export function parseSentEvent(raw: unknown): SentEvent | undefined;
export function parseSentEvent(raw: unknown): unknown {
  return readEvent(raw, (each, value) => each.parseSent(value));
}

/** The events in a batch sent. Kinds and fields not known here are left out; the rest stays. */
export const parseSentEvents = (raw: readonly unknown[]): SentEvent[] =>
  raw.flatMap((each) => parseSentEvent(each) ?? []);

/** Whether `event` holds a path, so sending all of it needs the vault's key. */
export const hasPaths = (event: DiagnosticEvent): boolean => {
  const values: Readonly<Record<string, unknown>> = event;
  return Object.entries(fieldsOf(event._tag)).some(
    ([name, each]) => each.holdsPath && values[name] !== undefined,
  );
};

/**
 * `event` as it may leave the device: each path as its token under the
 * vault's `key`. Without a key its paths are left out, so a sender that waits
 * for the key keeps back what `hasPaths`. Everything that leaves the device
 * (to the server, to a diagnostic file) goes through here.
 */
export function sentEvent<Tag extends EventTag>(
  event: DiagnosticEvent<Tag>,
  key: PathKey | undefined,
): SentEvent<Tag>;
export function sentEvent(event: DiagnosticEvent, key: PathKey | undefined): unknown {
  return readEvent(event, (each, value) => each.send(value, key));
}
