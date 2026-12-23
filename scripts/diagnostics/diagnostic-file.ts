// Reads diagnostic events from a diagnostic file (診斷檔): what 標記問題… in
// local mode (本機模式) gives in place of sending, one event on each line as
// JSON, the same as the server logs them.
import type { EventSource } from "./event-source.ts";
import { readLoggedEvent } from "./logged-event.ts";
import { Problem } from "./problem.ts";

const eventIn = (line: string): ReturnType<typeof readLoggedEvent> => {
  try {
    return readLoggedEvent(JSON.parse(line));
  } catch {
    return undefined;
  }
};

/** The events in the file at `path`, all of them whatever the range. Throws a `Problem` when it has none. */
export const diagnosticFile = async (
  path: string,
  readFile: (path: string) => Promise<string>,
): Promise<EventSource> => {
  let text;
  try {
    text = await readFile(path);
  } catch (error) {
    throw new Problem(
      `Cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  const events = lines.flatMap((line) => eventIn(line) ?? []);
  if (events.length === 0) {
    throw new Problem(`${path} is not a diagnostic file: no line of it is an event.`);
  }
  const unread = lines.length - events.length;
  const notices =
    unread === 0
      ? []
      : [`${unread} line${unread === 1 ? "" : "s"} of ${path} could not be read as an event.`];
  return async () => ({ events, notices });
};
