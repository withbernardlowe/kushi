import { field } from "../field.ts";
import { API_ROUTES } from "./server-request.ts";

/**
 * A request a device made to the API, until the answer began. The server's
 * event of it (`ServerRequest`) has the same `request`: what this one took
 * longer is the network. Which file it was about is in the server's.
 */
export const clientRequest = {
  route: field.oneOf([...API_ROUTES, "unknown"]),
  method: field.optional(field.oneOf(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"])),
  /** The HTTP status; none when no answer came. */
  status: field.optional(field.number),
  /** ServerUnreachable, when no answer came. */
  error: field.optional(field.errorTag),
  durationMs: field.number,
  /** The size of the request's body, in bytes. */
  requestBytes: field.optional(field.number),
  /** The ID the request carried (`REQUEST_HEADER`). */
  request: field.optional(field.id),
};
