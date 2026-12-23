// Recording diagnostic events: the interface the sync engine, the app, the
// CLI and the server record through. It is passed in, and it can neither
// fail nor throw: what is being diagnosed goes on whatever happens to it.
import {
  type About,
  type DiagnosticEvent,
  type EventOrigin,
  type EventTag,
  type FieldsOf,
  type NewEvent,
  parseDiagnosticEvent,
} from "./event.ts";
import type { DiagnosticId } from "./field.ts";

/** The kinds that tell how long something took: those `Recorder.start` starts. */
export type OperationTag = {
  [Tag in EventTag]: "durationMs" extends keyof FieldsOf<Tag> ? Tag : never;
}[EventTag];

/** The steps the kind `Tag` counts the time of. */
export type StepOf<Tag extends OperationTag> =
  FieldsOf<Tag> extends { readonly steps?: infer Steps } ? keyof NonNullable<Steps> : never;

/** Something under way, which becomes one event of the kind `Tag` when it ends. */
export type Operation<Tag extends OperationTag> = {
  /**
   * Its ID, for the events and the requests that are part of it. Undefined
   * when nothing is recorded, and then there is nothing to join.
   */
  readonly id: DiagnosticId | undefined;
  /** From now until the next step or the end, time counts to `name`; gone back to, a step adds up. */
  step(name: StepOf<Tag>): void;
  /** Records it, with how long it and its steps took. Only the first end counts. */
  end(fields: Omit<FieldsOf<Tag>, "durationMs" | "steps"> & Pick<About, "vault">): void;
};

export type Recorder = {
  record(event: NewEvent): void;
  /** Starts an operation, under a new ID or the one `about` gives. */
  start<Tag extends OperationTag>(tag: Tag, about?: About): Operation<Tag>;
};

/** The two clocks events are told by, in milliseconds. */
export type DiagnosticClock = {
  /** The time of day, which may jump: `Date.now`. */
  readonly now: () => number;
  /** A monotonic clock, for how long things take: `performance.now`. */
  readonly elapsed: () => number;
};

export type RecorderOptions = {
  readonly clock: DiagnosticClock;
  /** A new random ID, such as a UUID. */
  readonly newId: () => DiagnosticId;
  /** Where the events come from, asked at each one. */
  readonly origin: () => EventOrigin;
  /** Keeps or sends an event. It is not waited for, and what it throws is dropped. */
  readonly write: (event: DiagnosticEvent) => void;
};

/** Runs `run`, dropping whatever it throws, defects included. */
const quietly = (run: () => void): void => {
  // A promise's executor runs right away, and what it throws only rejects the promise.
  new Promise<void>((resolve) => {
    run();
    resolve();
  }).catch(() => undefined);
};

export const createRecorder = ({ clock, newId, origin, write }: RecorderOptions): Recorder => {
  const record = (event: Readonly<Record<string, unknown>>): void =>
    quietly(() => {
      // Reading it as if it came from outside leaves out what no field of its kind may hold.
      const stamped = parseDiagnosticEvent({
        ...event,
        ...origin(),
        id: newId(),
        at: clock.now(),
      });
      if (stamped !== undefined) write(stamped);
    });

  return {
    record,
    start(tag, about = {}) {
      const id = about.operation ?? newId();
      const began = clock.elapsed();
      const steps = new Map<PropertyKey, number>();
      let current: { readonly name: PropertyKey; readonly since: number } | undefined;
      let ended = false;
      const closeStep = (now: number): void => {
        if (current === undefined) return;
        steps.set(current.name, (steps.get(current.name) ?? 0) + now - current.since);
      };
      return {
        id,
        step(name) {
          const now = clock.elapsed();
          closeStep(now);
          current = { name, since: now };
        },
        end(fields) {
          if (ended) return;
          ended = true;
          const now = clock.elapsed();
          closeStep(now);
          const took = [...steps].map(([name, ms]) => [name, Math.round(ms)] as const);
          record({
            vault: about.vault,
            ...fields,
            _tag: tag,
            operation: id,
            durationMs: Math.round(now - began),
            ...(took.length === 0 ? {} : { steps: Object.fromEntries(took) }),
          });
        },
      };
    },
  };
};

/** Records nothing: what code that takes a recorder uses when it was given none. */
export const noRecorder: Recorder = {
  record: () => undefined,
  start: () => ({ id: undefined, step: () => undefined, end: () => undefined }),
};
