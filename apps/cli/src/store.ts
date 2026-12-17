// What the CLI keeps between runs. Tokens go in the user's config folder,
// one file per server that only the user can read: never in the vault, which
// git or another sync tool may carry away. A folder's binding to a vault and
// its sync state go in the folder's `.kushi/local/`, which never syncs.
import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type AsyncResult, err, fromPromise, ok, tryCatch } from "@kushi/core/lib/result/index.ts";
import { LOCAL_STATE_FOLDER } from "@kushi/core/sync/excluded-paths.ts";
import { EMPTY_MIRROR_BASE, type MirrorBase, type SkippedPath } from "@kushi/core/sync/mirror.ts";
import { codeOf } from "./node-folder.ts";
import type { Tokens } from "./server.ts";
import { isRecord } from "@kushi/core/lib/record/index.ts";

/** Reading or writing the CLI's own files failed. */
export class StoreFailed {
  readonly _tag = "StoreFailed";
  constructor(
    readonly file: string,
    readonly cause: unknown,
  ) {}
}

/** The JSON in `file`; undefined when there is no such file. */
const readJson = async (file: string): AsyncResult<unknown, StoreFailed> => {
  const text = await fromPromise(readFile(file, "utf8"), (cause) => cause);
  if (text._tag === "Err") {
    return codeOf(text.error) === "ENOENT" ? ok(undefined) : err(new StoreFailed(file, text.error));
  }
  return tryCatch(
    (): unknown => JSON.parse(text.value),
    (cause) => new StoreFailed(file, cause),
  );
};

/** Writes `value` as JSON to `file` through a temporary file, readable by the user alone. */
const writeJson = async (file: string, value: unknown): AsyncResult<void, StoreFailed> => {
  const dir = join(file, "..");
  const made = await fromPromise(mkdir(dir, { recursive: true, mode: 0o700 }), (cause) => cause);
  if (made._tag === "Err") return err(new StoreFailed(file, made.error));
  const temp = `${file}.${randomUUID()}.tmp`;
  const text = `${JSON.stringify(value, null, 2)}\n`;
  const written = await fromPromise(writeFile(temp, text, { mode: 0o600 }), (cause) => cause);
  if (written._tag === "Err") return err(new StoreFailed(file, written.error));
  // The umask may have taken bits off, never added any; set it exactly.
  await fromPromise(chmod(temp, 0o600), () => undefined);
  const renamed = await fromPromise(rename(temp, file), (cause) => cause);
  return renamed._tag === "Err" ? err(new StoreFailed(file, renamed.error)) : ok(undefined);
};

// Tokens --------------------------------------------------------------------

/** The file holding the tokens for the server at `origin`. */
export const tokenFile = (configDir: string, origin: string): string =>
  join(configDir, "servers", `${encodeURIComponent(origin)}.json`);

export const saveTokens = (configDir: string, origin: string, tokens: Tokens) =>
  writeJson(tokenFile(configDir, origin), { server: origin, ...tokens });

/** The tokens for `origin`; undefined when the user has not signed in there. */
export const loadTokens = async (
  configDir: string,
  origin: string,
): AsyncResult<Tokens | undefined, StoreFailed> => {
  const file = tokenFile(configDir, origin);
  const json = await readJson(file);
  if (json._tag === "Err" || json.value === undefined) return ok(undefined);
  const value = json.value;
  if (!isRecord(value) || typeof value["accessToken"] !== "string") {
    return err(new StoreFailed(file, "not a token file"));
  }
  const refreshToken = value["refreshToken"];
  const expiresAt = value["expiresAt"];
  return ok({
    accessToken: value["accessToken"],
    ...(typeof refreshToken === "string" ? { refreshToken } : {}),
    ...(typeof expiresAt === "number" ? { expiresAt } : {}),
  });
};

export const deleteTokens = async (
  configDir: string,
  origin: string,
): AsyncResult<void, StoreFailed> => {
  const file = tokenFile(configDir, origin);
  const removed = await fromPromise(unlink(file), (cause) => cause);
  if (removed._tag === "Err" && codeOf(removed.error) !== "ENOENT") {
    return err(new StoreFailed(file, removed.error));
  }
  return ok(undefined);
};

// A folder's binding and sync state -----------------------------------------

/** Which server and vault a folder mirrors. */
export type Binding = { readonly server: string; readonly vault: string };

/** Where a folder's last sync left off. */
export type SyncState = {
  readonly cursor: string | undefined;
  readonly base: MirrorBase;
  /** What the last sync left as it was, for `kushi status`. */
  readonly skipped: readonly SkippedPath[];
};

const stateDir = (folder: string) => join(folder, ...LOCAL_STATE_FOLDER.split("/"));
const bindingFile = (folder: string) => join(stateDir(folder), "binding.json");
const stateFile = (folder: string) => join(stateDir(folder), "state.json");

export const saveBinding = (folder: string, binding: Binding) =>
  writeJson(bindingFile(folder), binding);

/** The folder's binding; undefined when `kushi init` has not bound it. */
export const loadBinding = async (
  folder: string,
): AsyncResult<Binding | undefined, StoreFailed> => {
  const file = bindingFile(folder);
  const json = await readJson(file);
  if (json._tag === "Err") return json;
  const value = json.value;
  if (value === undefined) return ok(undefined);
  if (
    !isRecord(value) ||
    typeof value["server"] !== "string" ||
    typeof value["vault"] !== "string"
  ) {
    return err(new StoreFailed(file, "not a binding"));
  }
  return ok({ server: value["server"], vault: value["vault"] });
};

export const EMPTY_STATE: SyncState = { cursor: undefined, base: EMPTY_MIRROR_BASE, skipped: [] };

export const saveState = (folder: string, state: SyncState) => writeJson(stateFile(folder), state);

const parseSkipped = (value: unknown): SkippedPath[] =>
  Array.isArray(value)
    ? value.flatMap((entry): SkippedPath[] => {
        if (!isRecord(entry) || typeof entry["path"] !== "string") return [];
        const reason = entry["reason"];
        if (
          reason !== "cannotHold" &&
          reason !== "caseClash" &&
          reason !== "kindClash" &&
          reason !== "changedDuringSync"
        ) {
          return [];
        }
        const detail = entry["detail"];
        return [
          typeof detail === "string"
            ? { path: entry["path"], reason, detail }
            : { path: entry["path"], reason },
        ];
      })
    : [];

/** The folder's sync state; the empty state before its first sync. */
export const loadState = async (folder: string): AsyncResult<SyncState, StoreFailed> => {
  const file = stateFile(folder);
  const json = await readJson(file);
  if (json._tag === "Err") return json;
  const value = json.value;
  if (value === undefined) return ok(EMPTY_STATE);
  const base = isRecord(value) ? value["base"] : undefined;
  if (!isRecord(value) || !isRecord(base) || !isRecord(base["files"])) {
    return err(new StoreFailed(file, "not a sync state"));
  }
  const files = Object.fromEntries(
    Object.entries(base["files"]).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
  const folders = Array.isArray(base["folders"])
    ? base["folders"].filter((entry): entry is string => typeof entry === "string")
    : [];
  const cursor = value["cursor"];
  return ok({
    cursor: typeof cursor === "string" ? cursor : undefined,
    base: { files, folders },
    skipped: parseSkipped(value["skipped"]),
  });
};

/**
 * Where the CLI keeps what it needs between runs: the tokens per server,
 * and each folder's binding and sync state. An adapter: `nodeStore` on disk,
 * an in-memory one in tests.
 */
export type CliStore = {
  readonly saveTokens: (origin: string, tokens: Tokens) => AsyncResult<void, StoreFailed>;
  /** The tokens for `origin`; undefined when the user has not signed in there. */
  readonly loadTokens: (origin: string) => AsyncResult<Tokens | undefined, StoreFailed>;
  readonly deleteTokens: (origin: string) => AsyncResult<void, StoreFailed>;
  readonly saveBinding: (folder: string, binding: Binding) => AsyncResult<void, StoreFailed>;
  /** The folder's binding; undefined when `kushi init` has not bound it. */
  readonly loadBinding: (folder: string) => AsyncResult<Binding | undefined, StoreFailed>;
  readonly saveState: (folder: string, state: SyncState) => AsyncResult<void, StoreFailed>;
  /** The folder's sync state; the empty state before its first sync. */
  readonly loadState: (folder: string) => AsyncResult<SyncState, StoreFailed>;
};

/** The store on disk: tokens under `configDir`, the rest in each folder's `.kushi/local/`. */
export const nodeStore = (configDir: string): CliStore => ({
  saveTokens: (origin, tokens) => saveTokens(configDir, origin, tokens),
  loadTokens: (origin) => loadTokens(configDir, origin),
  deleteTokens: (origin) => deleteTokens(configDir, origin),
  saveBinding,
  loadBinding,
  saveState,
  loadState,
});
