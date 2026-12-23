// The server's log, for tests: everything the Worker and its Durable Objects
// print, and the diagnostic events among it.
import { vi } from "vitest";
import { tryCatch } from "@kushi/core/lib/result/index.ts";
import { parseSentEvent, type SentEvent } from "@kushi/core/sync/diagnostics/index.ts";

const METHODS = ["log", "info", "debug", "warn", "error"] as const;

const textOf = (value: unknown): string =>
  value instanceof Error
    ? `${value.name}: ${value.message} ${value.stack ?? ""}`
    : typeof value === "string"
      ? value
      : JSON.stringify(value);

/** Takes over the console until the test's mocks are restored. */
export const captureLog = () => {
  const lines: string[] = [];
  for (const method of METHODS) {
    vi.spyOn(console, method).mockImplementation((...values: readonly unknown[]) => {
      lines.push(values.map(textOf).join(" "));
    });
  }
  const all = (): SentEvent[] =>
    lines.flatMap((line) => {
      const json = tryCatch(
        (): unknown => JSON.parse(line),
        () => undefined,
      );
      return json._tag === "Ok" ? (parseSentEvent(json.value) ?? []) : [];
    });
  /** The server's own events, one for each request. */
  const events = (): SentEvent<"ServerRequest">[] =>
    all().flatMap((event) => (event._tag === "ServerRequest" ? [event] : []));
  return {
    /** Each line printed, whole. */
    lines,
    events,
    /** The events devices sent, as the server wrote them. */
    fromDevices: (): SentEvent[] => all().filter((event) => event._tag !== "ServerRequest"),
    /** The events once there are `count` of them: they are written after the answer. */
    settled: (count: number): Promise<SentEvent<"ServerRequest">[]> =>
      vi.waitFor(() => {
        const seen = events();
        if (seen.length < count) return Promise.reject(new Error(`${seen.length} events so far`));
        return Promise.resolve(seen);
      }),
  };
};
