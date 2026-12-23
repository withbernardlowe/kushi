import { field } from "../field.ts";
import { failureFields } from "./failure.ts";

/**
 * A vault read and written on a server (遠端模式) found that it can be
 * reached again, or no longer: then changes wait to be sent.
 */
export const connectionChanged = {
  server: field.oneOf(["reached", "unreachable"]),
  /** The request that said so; none when the browser did. */
  ...failureFields,
  /** How many changes waited to be sent (待送) then. */
  waiting: field.number,
};
