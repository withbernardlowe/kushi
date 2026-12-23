// The events devices send (診斷紀錄): read, checked, and written to Workers
// Logs beside the server's own. The server keeps none of them.
import { isRecord } from "@kushi/core/lib/record/index.ts";
import { tryCatch } from "@kushi/core/lib/result/index.ts";
import { decodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import {
  BATCH_EVENTS,
  BATCH_MAX_BYTES,
  diagnosticId,
  EVENT_AGE_MS,
  parseSentEvents,
} from "@kushi/core/sync/diagnostics/index.ts";
import { badRequest, refuse } from "../api/answers.ts";
import { readAtMost } from "../api/files.ts";
import { logEvent } from "./log.ts";

/** Whether the URL path `path` is where devices send their events (`diagnosticsPaths.events`). */
export const isDeviceEvents = (path: string): boolean =>
  /^\/api\/vaults\/[^/]+\/diagnostics$/.test(path);

/**
 * Logs the events in the body, a `DiagnosticsBody` a device that may read
 * `vault` sent. Left out are those of a kind this server does not know, those
 * that say they are the server's own, and those more than seven days old by
 * the device's own clock, which may be wrong. Each is logged as about
 * `vault`, whatever it says, with when it was sent and received.
 */
export const deviceEvents = async (request: Request, vault: string): Promise<Response> => {
  const tooLarge = () => refuse(413, { error: "too_large", limit: BATCH_MAX_BYTES });
  if (Number(request.headers.get("Content-Length") ?? 0) > BATCH_MAX_BYTES) return tooLarge();
  const bytes =
    request.body === null ? new Uint8Array() : await readAtMost(request.body, BATCH_MAX_BYTES);
  if (bytes === undefined) return tooLarge();
  const text = decodeUtf8(bytes);
  const body = tryCatch(
    (): unknown => (text._tag === "Ok" ? JSON.parse(text.value) : undefined),
    () => undefined,
  );
  const batch = body._tag === "Ok" && isRecord(body.value) ? body.value : {};
  const { sentAt, events } = batch;
  if (typeof sentAt !== "number" || !Array.isArray(events) || events.length > BATCH_EVENTS) {
    return badRequest(
      `A batch has \`sentAt\`, and \`events\`, an array of at most ${BATCH_EVENTS}.`,
    );
  }
  const receivedAt = Date.now();
  for (const event of parseSentEvents(events)) {
    if (event.source === "server" || event._tag === "ServerRequest") continue;
    if (event.at < sentAt - EVENT_AGE_MS) continue;
    logEvent({ ...event, vault: diagnosticId(vault), sentAt, receivedAt });
  }
  return new Response(null, { status: 204 });
};
