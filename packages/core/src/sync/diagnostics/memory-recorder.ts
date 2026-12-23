// A recorder that keeps its events in memory, for tests to look at.
import { panic } from "../../lib/result/index.ts";
import type { DiagnosticEvent, EventOrigin } from "./event.ts";
import { diagnosticId } from "./field.ts";
import { createRecorder, type DiagnosticClock, type Recorder } from "./recorder.ts";

export type MemoryRecorder = Recorder & {
  /** What was recorded, oldest first. */
  readonly events: readonly DiagnosticEvent[];
};

/** Its IDs are `id-1`, `id-2`…; without a clock, time stands still. */
export const createMemoryRecorder = ({
  clock = { now: () => 0, elapsed: () => 0 },
  origin = () => ({ source: "app", environment: "development" }),
}: {
  readonly clock?: DiagnosticClock;
  readonly origin?: () => EventOrigin;
} = {}): MemoryRecorder => {
  const events: DiagnosticEvent[] = [];
  let ids = 0;
  const recorder = createRecorder({
    clock,
    newId: () => diagnosticId(`id-${++ids}`) ?? panic("a number makes an ID"),
    origin,
    write: (event) => {
      events.push(event);
    },
  });
  return { ...recorder, events };
};
