// A memory server vault behind the HTTP API, for tests of what the app's
// requests carry: the fake server's own `openVault` makes none. Only the
// requests a vault read and written on the server makes are answered; the
// live connection never opens.
import {
  type FileNotFound,
  type FolderNotEmpty,
  type NotePath,
  parseNotePath,
} from "@kushi/core/core/vault/index.ts";
import { isRecord } from "@kushi/core/lib/record/index.ts";
import { panic, type Result } from "@kushi/core/lib/result/index.ts";
import { decodeUtf8, encodeUtf8 } from "@kushi/core/lib/utf8/index.ts";
import {
  type Fetch,
  HASH_HEADER,
  type HttpInit,
  type HttpResponse,
  VERSION_HEADER,
} from "@kushi/core/sync/http-server-vault.ts";
import type { ServerVault } from "@kushi/core/sync/index.ts";

const answer = (
  status: number,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): HttpResponse => {
  const bytes = body instanceof Uint8Array ? body : encodeUtf8(JSON.stringify(body));
  return {
    status,
    headers: { get: (name) => headers[name] ?? null },
    arrayBuffer: async () => new Uint8Array(bytes).buffer,
    json: async () => body,
  };
};

const pathOf = (raw: unknown): NotePath => {
  const path = parseNotePath(typeof raw === "string" ? raw : "");
  return path._tag === "Ok" ? path.value : panic(`Not a path: ${String(raw)}`);
};

const jsonOf = (body: HttpInit["body"]): Readonly<Record<string, unknown>> => {
  const text = body === undefined || typeof body === "string" ? body : decodeUtf8(body);
  const parsed: unknown = JSON.parse(
    typeof text === "string" ? text : text?._tag === "Ok" ? text.value : "{}",
  );
  return isRecord(parsed) ? parsed : panic("The body is not an object");
};

type Refused = { readonly _tag: string };

/** An error of the protocol as its response. */
const refused = (error: Refused | FileNotFound | FolderNotEmpty): HttpResponse => {
  const path = "path" in error ? { path: error.path } : {};
  switch (error._tag) {
    case "FileNotFound":
      return answer(404, { error: "not_found", ...path });
    case "AlreadyExists":
      return answer(409, { error: "already_exists", ...path });
    case "FolderNotEmpty":
      return answer(409, { error: "folder_not_empty" });
    case "VersionConflict":
      return answer(412, {
        error: "version_conflict",
        ...("current" in error ? { current: error.current } : {}),
        ...path,
      });
    default:
      return panic(`The memory server does not refuse with ${error._tag}`);
  }
};

const answered = <T>(result: Result<T, Refused>, body: (value: T) => HttpResponse) =>
  result._tag === "Ok" ? body(result.value) : refused(result.error);

/** Answers the API's requests for the vault `vault`, whatever its ID, with what it holds. */
export const overHttp =
  (vault: ServerVault): Fetch =>
  async (url, { method, headers, body }) => {
    const { pathname, searchParams } = new URL(url);
    const route = `${method} ${pathname.split("/").at(-1)}`;
    const path = () => pathOf(searchParams.get("path"));
    const expected = headers["If-Match"];
    const content = (): Uint8Array<ArrayBuffer> =>
      body instanceof Uint8Array ? body : panic("An upload has bytes");
    switch (route) {
      case "GET list":
        return answered(await vault.list(), (listing) => answer(200, listing));
      case "GET changes":
        return answered(await vault.changesSince(searchParams.get("cursor") ?? ""), (changes) =>
          answer(200, changes),
        );
      case "GET files":
        return answered(await vault.read(path()), (file) =>
          answer(200, file.content, { [VERSION_HEADER]: file.version, [HASH_HEADER]: file.hash }),
        );
      case "PUT files": {
        const of = searchParams.get("conflictOf");
        return answered(
          expected === undefined
            ? await vault.create(path(), content(), of === null ? {} : { conflictOf: pathOf(of) })
            : await vault.write(path(), content(), expected),
          (written) => answer(200, written),
        );
      }
      case "DELETE files":
        return answered(await vault.deleteFile(path(), expected ?? ""), () => answer(204, {}));
      case "PUT folders":
        return answered(await vault.createFolder(path()), () => answer(201, {}));
      case "DELETE folders":
        return answered(await vault.deleteFolder(path()), () => answer(204, {}));
      case "POST move": {
        const { from, to, links, expected: at } = jsonOf(body);
        return answered(
          await vault.move(pathOf(from), pathOf(to), {
            links: links === "rewrite" ? "rewrite" : "keep",
            ...(typeof at === "string" ? { expected: at } : {}),
          }),
          (moved) => answer(200, moved),
        );
      }
      case "POST notes": {
        const { paths } = jsonOf(body);
        return answered(
          await vault.readMany(Array.isArray(paths) ? paths.map(pathOf) : []),
          (notes) => answer(200, encodeUtf8(notes.map((note) => JSON.stringify(note)).join("\n"))),
        );
      }
      case "POST reports":
        return answer(204, {});
      case "GET activity":
        return answered(await vault.activity(), (page) => answer(200, page));
      default:
        // The live connection and thumbnails: not now.
        return answer(503, {});
    }
  };
