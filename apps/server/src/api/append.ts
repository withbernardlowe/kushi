// `POST /api/vaults/{id}/append?path=…`: appends (追加) text to the end of a
// section of a note, in one step and without a version. The caller has
// checked the credential may append to the vault.
import { err, fromPromise, ok, type Result } from "@kushi/core/lib/result/index.ts";
import { isRecord } from "@kushi/core/lib/record/index.ts";
import { isNote, type NotePath } from "@kushi/core/core/vault/index.ts";
import { type Heading, parseHeading } from "@kushi/core/editor/core/index.ts";
import type { AppendResult } from "@kushi/core/sync/http-server-vault.ts";
import { reply } from "../reply.ts";
import type { VaultObject } from "../vault/vault-object.ts";

/** The header that makes an append safe to send again. */
export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";

/** The longest Idempotency-Key kept. */
const KEY_LENGTH = 255;

/** An append as asked for. */
export type AppendRequest = {
  readonly heading: Heading | undefined;
  readonly text: string;
  readonly idempotencyKey: string | undefined;
};

/** The request is not an append; `message` says why. */
export class InvalidAppend {
  readonly _tag = "InvalidAppend";
  constructor(readonly message: string) {}
}

const invalid = (message: string): Result<never, InvalidAppend> => err(new InvalidAppend(message));

/**
 * Reads an append from its body (`AppendBody`) and its Idempotency-Key:
 * text that is not empty, and a heading, when given, written as `# records`.
 */
export const parseAppendRequest = (
  body: unknown,
  idempotencyKey: string | null,
): Result<AppendRequest, InvalidAppend> => {
  if (!isRecord(body)) return invalid("An append's body is a JSON object.");
  const text = body["text"];
  if (typeof text !== "string" || text === "") return invalid("`text` is the text to append.");
  const raw = body["heading"];
  if (raw !== undefined && typeof raw !== "string") return invalid("`heading` is a string.");
  const heading = raw === undefined ? undefined : parseHeading(raw);
  if (heading?._tag === "Err") {
    return invalid("`heading` is `#` to `######`, a space, then the heading's text.");
  }
  if (idempotencyKey !== null && (idempotencyKey === "" || idempotencyKey.length > KEY_LENGTH)) {
    return invalid(`${IDEMPOTENCY_KEY_HEADER} is 1 to ${KEY_LENGTH} characters.`);
  }
  return ok({ heading: heading?.value, text, idempotencyKey: idempotencyKey ?? undefined });
};

/** The status an append answers with: 201 when it created the note. */
export const appendStatus = (result: AppendResult): number => (result.created ? 201 : 200);

/** Answers `POST append` of the note at `path` for `device`, the credential sending it. */
export const appendToNote = async (
  request: Request,
  path: NotePath,
  vault: DurableObjectStub<VaultObject>,
  device: string,
): Promise<Response> => {
  const invalidRequest = (message: string) => reply(400, { error: "invalid_request", message });
  if (!isNote(path)) return invalidRequest("Only a note (`.md`) is appended to.");
  const body = await fromPromise(
    () => request.json<unknown>(),
    () => undefined,
  );
  const append = parseAppendRequest(
    body._tag === "Ok" ? body.value : undefined,
    request.headers.get(IDEMPOTENCY_KEY_HEADER),
  );
  if (append._tag === "Err") return invalidRequest(append.error.message);
  const { heading, text, idempotencyKey } = append.value;
  const outcome = await vault.append(path, heading, text, device, idempotencyKey);
  return outcome._tag === "Ok"
    ? reply(appendStatus(outcome.value), outcome.value)
    : reply(outcome.error.error === "already_exists" ? 409 : 404, outcome.error);
};
