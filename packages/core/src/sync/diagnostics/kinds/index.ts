// Every kind of diagnostic event, by its `_tag`. To add one, write its fields
// in a file of its own beside this one, and list it here: the types, the
// recorder, the reading and the path tokens all follow from the fields.
import { serverRequest } from "./server-request.ts";

export const KINDS = {
  ServerRequest: serverRequest,
};
