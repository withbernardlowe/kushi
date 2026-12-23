// A diagnostic event as the log holds it. Read loosely on purpose, unlike
// `parseSentEvent`: a server newer than this checkout may log kinds and fields
// this checkout does not know, and whoever looks for a problem wants them too.
import { isRecord } from "../../packages/core/src/lib/record/index.ts";

export type LoggedEvent = {
  readonly tag: string;
  readonly id: string;
  /** When it happened, in milliseconds since the epoch, on the clock of where it did. */
  readonly at: number;
  readonly source: string;
  readonly device: string | undefined;
  readonly operation: string | undefined;
  /** The client's ID of the request it is about. */
  readonly request: string | undefined;
  readonly commit: string | undefined;
  /** How far the server's clock was ahead of the device's as the event was sent; 0 when not known. */
  readonly offset: number;
  /** All of it, as logged. */
  readonly raw: Readonly<Record<string, unknown>>;
};

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/** `raw` as an event; undefined when it is not one. */
export const readLoggedEvent = (raw: unknown): LoggedEvent | undefined => {
  if (!isRecord(raw)) return undefined;
  const [tag, id, source] = [text(raw["_tag"]), text(raw["id"]), text(raw["source"])];
  const { at, sentAt, receivedAt } = raw;
  if (tag === undefined || id === undefined || source === undefined) return undefined;
  if (typeof at !== "number" || !Number.isFinite(at)) return undefined;
  return {
    tag,
    id,
    at,
    source,
    device: text(raw["device"]),
    operation: text(raw["operation"]),
    request: text(raw["request"]),
    commit: text(raw["commit"]),
    offset: typeof sentAt === "number" && typeof receivedAt === "number" ? receivedAt - sentAt : 0,
    raw,
  };
};
