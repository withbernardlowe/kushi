// Exceptions nothing caught, as diagnostic events: which kind and where in
// the code, never the message. The app tells `caught` of each.
import { isRecord } from "../../lib/record/index.ts";
import { STACK_FRAMES, type StackFrame, stackFrame } from "./field.ts";
import { EXCEPTION_NAMES, type EXCEPTION_SOURCES } from "./kinds/uncaught-exception.ts";
import type { Recorder } from "./recorder.ts";

export type ExceptionSource = (typeof EXCEPTION_SOURCES)[number];
export type ExceptionName = (typeof EXCEPTION_NAMES)[number];

/** The name of `error` when it is a known one; another name is "other", as it can be any text. */
export const exceptionNameOf = (error: unknown): ExceptionName => {
  if (!(error instanceof Error)) return "not-an-error";
  return EXCEPTION_NAMES.find((name) => name === error.name && name !== "not-an-error") ?? "other";
};

/** A line of a V8 stack (Chromium, Node, Workers): `    at name (place)`. */
const V8_LINE = /^\s+at /;
const PLACE = /^(.+):(\d+):(\d+)$/;

/** The part of a stack's line that says where: a URL, a line and a column. */
const placeIn = (line: string, isV8: boolean): string =>
  isV8
    ? (/\(([^()]*)\)$/.exec(line)?.[1] ?? line.replace(/^\s+at (?:async )?/, ""))
    : line.slice(line.lastIndexOf("@") + 1);

/** Where `error` was thrown, from its stack: only the places, never its message. */
export const framesOf = (error: unknown): readonly StackFrame[] => {
  const stack = error instanceof Error && isRecord(error) ? error["stack"] : undefined;
  if (typeof stack !== "string") return [];
  const lines = stack.trimEnd().split("\n");
  const isV8 = V8_LINE.test(lines.at(-1) ?? "");
  let places = lines;
  if (isV8) {
    // V8 puts the message first, and it can hold lines that look like places:
    // it is taken off as it is, and only the lines at the end count.
    const { message } = error instanceof Error ? error : { message: "" };
    const at = message === "" ? -1 : stack.indexOf(message);
    const rest =
      at === -1
        ? lines
        : stack
            .slice(at + message.length)
            .trimEnd()
            .split("\n");
    places = rest.slice(rest.findLastIndex((line) => !V8_LINE.test(line)) + 1);
  }
  return places
    .flatMap((line) => {
      const [, file, row, column] = PLACE.exec(placeIn(line, isV8)) ?? [];
      return file === undefined ? [] : (stackFrame(file, Number(row), Number(column)) ?? []);
    })
    .slice(0, STACK_FRAMES);
};

/** How long the same exception again only counts. */
const REPEAT_MS = 60_000;

export type ExceptionLog = {
  /** Records `error`, or counts it when the same was recorded less than a minute ago. */
  caught(error: unknown, from: ExceptionSource, thrownAt?: StackFrame): void;
  /** Records what is counted so far, not waiting for the minute to pass. */
  flush(): void;
};

/**
 * Records exceptions with `recorder`; `after` runs something later, and gives
 * what cancels it. `thrownAt` stands in for the stack of one that has none.
 */
export const createExceptionLog = ({
  recorder,
  after,
}: {
  readonly recorder: Recorder;
  readonly after: (ms: number, run: () => void) => () => void;
}): ExceptionLog => {
  /** The exceptions recorded less than a minute ago, by what makes them the same: what records their count. */
  const recent = new Map<string, { again: () => void; close: () => void }>();
  return {
    caught(error, from, thrownAt) {
      const name = exceptionNameOf(error);
      const frames = framesOf(error);
      const stack = frames.length > 0 ? frames : thrownAt === undefined ? undefined : [thrownAt];
      const same = JSON.stringify([from, name, stack]);
      const known = recent.get(same);
      if (known !== undefined) {
        known.again();
        return;
      }
      const record = (times: number) =>
        recorder.record({ _tag: "UncaughtException", from, name, stack, times });
      let repeats = 0;
      const close = () => {
        cancel();
        recent.delete(same);
        if (repeats > 0) record(repeats);
      };
      const cancel = after(REPEAT_MS, close);
      recent.set(same, {
        again: () => {
          repeats += 1;
        },
        close,
      });
      record(1);
    },
    flush() {
      for (const { close } of recent.values()) close();
    },
  };
};
