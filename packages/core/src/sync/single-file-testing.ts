// A folder and a vault synced in full once, and what changes on either side
// after: shared by the tests of the single-file sync (單檔同步), sending
// (`sync-files.test.ts`) and receiving (`receive-changes.test.ts`).
import { notePath } from "../core/vault/vault-contract.ts";
import { panic, type Result } from "../lib/result/index.ts";
import { decodeUtf8, encodeUtf8 } from "../lib/utf8/index.ts";
import type { SizeLimits } from "./limits.ts";
import { EMPTY_LOCAL_SYNC_STATE, type LocalSyncState } from "./local-state.ts";
import { createMemoryLocalFolder, type MemoryLocalFolder } from "./memory-local-folder.ts";
import { createMemoryServerVault, type MemoryServerVault } from "./memory-server.ts";
import { type KnownFiles, syncMirror } from "./mirror.ts";
import type { ServerVault } from "./protocol.ts";

const AT = new Date(2026, 11, 10, 9, 5);

export const unwrap = <T>(result: Result<T, unknown>): T =>
  result._tag === "Ok" ? result.value : panic("expected Ok", result.error);

/** A server whose time goes on by a second with each `tick`. */
export type Remote = MemoryServerVault & { readonly tick: () => void };

export type World = {
  readonly local: MemoryLocalFolder;
  readonly remote: Remote;
  readonly state: LocalSyncState;
  readonly known: KnownFiles;
};

export type WorldOptions = { readonly caseSensitive?: boolean; readonly limits?: SizeLimits };

/** `world` once synced in full. */
export const fullSync = async (
  world: Pick<World, "local" | "remote" | "state">,
  options: WorldOptions = {},
): Promise<World> => {
  const { local, remote, state } = world;
  const report = unwrap(await syncMirror({ local, remote, ...state, now: () => AT, ...options }));
  const { cursor, base, skipped, reports, unsentConflictCopies, modifiedAt, known } = report;
  return {
    local,
    remote,
    state: { cursor, base, skipped, reports, unsentConflictCopies, modifiedAt },
    known,
  };
};

/** A folder and a vault holding `files`, synced in full once; each write there is a second later. */
export const syncedWorld = (
  files: Readonly<Record<string, string>>,
  options: WorldOptions = {},
): Promise<World> => {
  let time = 1000;
  const remote = {
    ...createMemoryServerVault({ files }, { now: () => time }),
    tick: () => {
      time += 1000;
    },
  };
  const local = createMemoryLocalFolder({}, options);
  return fullSync({ local, remote, state: EMPTY_LOCAL_SYNC_STATE }, options);
};

/** Writes `text` at `raw` in the folder, over what is there. */
export const writeHere = async (local: MemoryLocalFolder, raw: string, text: string) =>
  unwrap(await local.write(notePath(raw), encodeUtf8(text), local.hashOf(notePath(raw))));

/** Deletes the file at `raw` from the folder, as another program does. */
export const deleteHere = async (local: MemoryLocalFolder, raw: string) =>
  unwrap(await local.deleteFile(notePath(raw), local.hashOf(notePath(raw)) ?? ""));

/** Writes `text` at `raw` on the server as another device: over the file there, or a new one. */
export const writeThere = async (remote: Remote, raw: string, text: string) => {
  remote.tick();
  const phone = remote.asDevice("手機");
  const there = await remote.read(notePath(raw));
  unwrap(
    there._tag === "Ok"
      ? await phone.write(notePath(raw), encodeUtf8(text), there.value.version)
      : await phone.create(notePath(raw), encodeUtf8(text)),
  );
};

/** Deletes the file at `raw` on the server, as another device. */
export const deleteThere = async (remote: MemoryServerVault, raw: string) => {
  const { version } = unwrap(await remote.read(notePath(raw)));
  unwrap(await remote.asDevice("手機").deleteFile(notePath(raw), version));
};

/** Every file on the server with its text, and every folder. */
export const onServer = async (server: ServerVault): Promise<Record<string, string>> => {
  const { entries } = unwrap(await server.list());
  const texts = entries.map(async (entry): Promise<[string, string]> => [
    entry.path,
    entry.kind === "folder"
      ? "(folder)"
      : unwrap(decodeUtf8(unwrap(await server.read(entry.path)).content)),
  ]);
  return Object.fromEntries(await Promise.all(texts));
};
