// The `kushi` command: signs in to Kushi servers and mirrors a vault on one
// into a local folder that Obsidian and git can open. Everything it touches
// outside (the servers, the clock, the terminal) comes in through `CliDeps`,
// so the tests run it from its commands against servers in memory.
import { isAbsolute, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  type AsyncResult,
  err,
  gen,
  ok,
  panic,
  type Result,
  tryCatch,
  unreachable,
} from "@kushi/core/lib/result/index.ts";
import {
  excludedOnServer,
  type MirrorError,
  type MirrorReport,
  pruneExcludedOnServer,
  type SkippedPath,
  syncMirror,
} from "@kushi/core/sync/mirror.ts";
import { followChanges } from "@kushi/core/sync/follow-changes.ts";
import type { LocalFolder } from "@kushi/core/sync/local-folder.ts";
import {
  API_VERSION,
  checkApiVersion,
  type RequestError,
  type ServerVault,
} from "@kushi/core/sync/protocol.ts";
import type { VaultSummary } from "@kushi/core/sync/http-server-vault.ts";
import type { OpenFolder } from "./node-folder.ts";
import type { AuthError, Authenticator, OpenServer, ServerClient, Tokens } from "./server.ts";
import type { Binding, CliStore, SyncState } from "./store.ts";

export type CliDeps = {
  /** The folder the command runs in. */
  readonly cwd: string;
  /** Where the tokens, and each folder's binding and sync state, are kept. */
  readonly store: CliStore;
  /** Opens a folder as the local side of a mirror. */
  readonly openFolder: OpenFolder;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly openServer: OpenServer;
  readonly auth: Authenticator;
  readonly now: () => Date;
  /** Whose file naming rules apply (`process.platform`). */
  readonly platform: string;
  /** Whether the file system tells names apart by case; probed when not given. */
  readonly caseSensitive?: boolean;
  /** Asks the user to pick one of `options`; gives its index, or undefined. */
  readonly choose: (question: string, options: readonly string[]) => Promise<number | undefined>;
  /**
   * Waits: between looks at the local folder in `kushi sync --watch`, and
   * before connecting to the server again. Ends early when `signal` aborts.
   */
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Stops `kushi sync --watch`. */
  readonly signal?: AbortSignal;
};

const USAGE = `用法：
  kushi login <伺服器網址>
  kushi logout <伺服器網址>
  kushi init <目錄> --server <伺服器網址> [--vault <筆記庫>]
  kushi import <目錄> --server <伺服器網址> (--vault <筆記庫> | --create <名稱>)
  kushi sync [--watch] [--interval <秒>]
  kushi status
  kushi prune-ignored
  kushi search <文字>`;

/** A command failed in a way the user should hear about; the message says what to do. */
class Failure {
  readonly _tag = "Failure";
  constructor(
    readonly message: string,
    readonly code = 1,
  ) {}
}

const usage = (message: string) => new Failure(`${message}\n\n${USAGE}`, 2);

const originOf = (url: string | undefined): Result<string, Failure> => {
  if (url === undefined) return err(usage("少了伺服器網址。"));
  const parsed = tryCatch(
    () => new URL(url),
    () => undefined,
  );
  if (parsed._tag === "Err" || !/^https?:$/.test(parsed.value.protocol)) {
    return err(usage(`「${url}」不是網址。`));
  }
  return ok(parsed.value.origin);
};

const describeRequestError = (origin: string, error: RequestError): Failure => {
  switch (error._tag) {
    case "Unauthenticated":
    case "Forbidden":
      return new Failure(
        `${origin} 拒絕了這個授權（可能已撤銷，或沒有這個筆記庫的權限）。請重新執行 kushi login ${origin}`,
      );
    case "IncompatibleApiVersion":
      return versionFailure(origin, error.server);
    case "ServerUnreachable":
      return new Failure(`連不到 ${origin}。`);
    default:
      return unreachable(error);
  }
};

/** What went wrong signing in or out, as the CLI has always worded it. */
const authReason = (origin: string, error: AuthError): string => {
  switch (error._tag) {
    case "AuthorizationDenied":
      return error.error ?? "瀏覽器沒有帶回授權碼";
    case "LoginTimedOut":
      return "等太久，登入沒有完成";
    case "LoopbackUnavailable":
      return `開不了本機的連接埠（${String(error.cause)}）`;
    case "NoRefreshToken":
      return "沒有 refresh token";
    case "NotKushiServer":
      return error.status === undefined
        ? `${origin} 的 OAuth 設定讀不懂`
        : `${origin} 不像是 Kushi 伺服器（HTTP ${error.status}）`;
    case "RevocationFailed":
      return `撤銷失敗（HTTP ${error.status}）`;
    case "ServerUnreachable":
      return `連不到 ${origin}（${String(error.cause)}）`;
    case "StateMismatch":
      return "瀏覽器帶回的 state 不對";
    case "TokenRequestFailed":
      return `換不到 token（HTTP ${error.status} ${error.error ?? ""}）`;
    default:
      return unreachable(error);
  }
};

const versionFailure = (origin: string, server: number) =>
  new Failure(
    server > API_VERSION
      ? `${origin} 的 API 版本是 ${server}，這個 kushi 只支援到 ${API_VERSION}。請更新 kushi。`
      : `${origin} 的 API 版本是 ${server}，太舊了，這個 kushi 需要 ${API_VERSION}。請更新伺服器。`,
  );

const describeMirrorError = (origin: string, error: MirrorError): Failure =>
  error._tag === "LocalFolderFailed"
    ? new Failure(`讀寫本機的 ${error.path} 失敗：${String(error.cause)}`)
    : describeRequestError(origin, error);

const describeSkip = (skipped: SkippedPath): string => {
  switch (skipped.reason) {
    case "cannotHold":
      return `略過 ${skipped.path}：${skipped.detail ?? "這台電腦建立不了這個名稱"}`;
    case "caseClash":
      return `略過 ${skipped.path}：這個檔案系統不分大小寫，已經有只差大小寫的檔案`;
    case "kindClash":
      return `略過 ${skipped.path}：一邊是檔案、一邊是資料夾`;
    case "changedDuringSync":
      return `${skipped.path} 在同步時又被改了，下次同步再處理`;
    default:
      return unreachable(skipped.reason);
  }
};

export const runCli = async (argv: readonly string[], deps: CliDeps): Promise<number> => {
  const result = await run(argv, deps);
  if (result._tag === "Ok") return 0;
  deps.stderr(result.error.message);
  return result.error.code;
};

const run = async (argv: readonly string[], deps: CliDeps): AsyncResult<void, Failure> => {
  const parsed = tryCatch(
    () =>
      parseArgs({
        args: [...argv],
        allowPositionals: true,
        options: {
          server: { type: "string" },
          vault: { type: "string" },
          create: { type: "string" },
          watch: { type: "boolean" },
          interval: { type: "string" },
        },
      }),
    (cause) => usage(cause instanceof Error ? cause.message : String(cause)),
  );
  if (parsed._tag === "Err") return parsed;
  const { positionals, values } = parsed.value;
  const [command, target] = positionals;
  const folderAt = (dir: string) => (isAbsolute(dir) ? dir : resolve(deps.cwd, dir));

  switch (command) {
    case "login":
      return login(deps, target);
    case "logout":
      return logout(deps, target);
    case "init": {
      if (target === undefined) return err(usage("少了目錄。"));
      const bound = await bind(deps, folderAt(target), values.server, values.vault, undefined);
      return bound._tag === "Err" ? bound : ok(undefined);
    }
    case "import": {
      if (target === undefined) return err(usage("少了目錄。"));
      if (values.vault === undefined && values.create === undefined) {
        return err(usage("import 需要 --vault 或 --create。"));
      }
      const folder = folderAt(target);
      const bound = await bind(deps, folder, values.server, values.vault, values.create);
      if (bound._tag === "Err") return bound;
      return syncFolder(deps, folder, false, 0);
    }
    case "sync": {
      const seconds = Number(values.interval ?? "10");
      if (!Number.isFinite(seconds) || seconds <= 0) return err(usage("--interval 要是正數秒。"));
      return syncFolder(deps, deps.cwd, values.watch === true, seconds * 1000);
    }
    case "status":
      return status(deps, deps.cwd);
    case "prune-ignored":
      return prune(deps, deps.cwd);
    case "search":
      if (target === undefined || target === "") return err(usage("少了要搜尋的文字。"));
      return search(deps, deps.cwd, target);
    case undefined:
      deps.stdout(USAGE);
      return ok(undefined);
    default:
      return err(usage(`沒有「${command}」這個指令。`));
  }
};

// Signing in -----------------------------------------------------------------

const login = (deps: CliDeps, url: string | undefined): AsyncResult<void, Failure> =>
  gen(async function* () {
    const origin = yield* originOf(url);
    const tokens = yield* orFail(
      await deps.auth.login(origin),
      (error) => new Failure(`登入 ${origin} 失敗：${authReason(origin, error)}`),
    );
    yield* orFail(
      await deps.store.saveTokens(origin, tokens),
      (error) => new Failure(`存不了 token：${String(error.cause)}`),
    );
    deps.stdout(`已登入 ${origin}`);
  });

const logout = async (deps: CliDeps, url: string | undefined): AsyncResult<void, Failure> => {
  const origin = originOf(url);
  if (origin._tag === "Err") return origin;
  const tokens = await deps.store.loadTokens(origin.value);
  if (tokens._tag === "Ok" && tokens.value === undefined) {
    deps.stdout(`沒有登入 ${origin.value}`);
    return ok(undefined);
  }
  const revoked =
    tokens._tag === "Ok" && tokens.value !== undefined
      ? await deps.auth.revoke(origin.value, tokens.value)
      : undefined;
  const deleted = await deps.store.deleteTokens(origin.value);
  if (deleted._tag === "Err")
    return err(new Failure(`刪不了 token：${String(deleted.error.cause)}`));
  if (revoked?._tag !== "Ok") {
    const reason =
      revoked?._tag === "Err" ? authReason(origin.value, revoked.error) : "token 檔讀不了";
    return err(
      new Failure(
        `已刪除本機的 token，但伺服器沒有確認撤銷（${reason}）。可以在帳號頁撤銷這個授權。`,
      ),
    );
  }
  deps.stdout(`已登出 ${origin.value}，授權已撤銷`);
  return ok(undefined);
};

/** The server at `origin`, signed in, after checking it speaks a protocol version this CLI does. */
const connect = async (deps: CliDeps, origin: string): AsyncResult<ServerClient, Failure> => {
  const loaded = await deps.store.loadTokens(origin);
  if (loaded._tag === "Err")
    return err(new Failure(`讀不了 ${origin} 的 token，請重新執行 kushi login ${origin}`));
  if (loaded.value === undefined) {
    return err(new Failure(`還沒登入 ${origin}，請先執行 kushi login ${origin}`));
  }
  let tokens: Tokens = loaded.value;
  const accessToken = async (): Promise<string> => {
    const soon = deps.now().getTime() + 60_000;
    if (
      tokens.expiresAt !== undefined &&
      tokens.expiresAt < soon &&
      tokens.refreshToken !== undefined
    ) {
      const refreshed = await deps.auth.refresh(origin, tokens);
      if (refreshed._tag === "Ok") {
        tokens = refreshed.value;
        const saved = await deps.store.saveTokens(origin, tokens);
        if (saved._tag === "Err") {
          // Carry on with the new token in memory; the next run may find the
          // old refresh token already rotated away.
          deps.stderr(
            `警告：更新後的 token 存不進 ${saved.error.file}（${String(saved.error.cause)}），` +
              `下次執行可能要重新登入：kushi login ${origin}`,
          );
        }
      }
    }
    return tokens.accessToken;
  };
  const client = deps.openServer(origin, accessToken);
  const version = await client.apiVersion();
  if (version._tag === "Err") return err(describeRequestError(origin, version.error));
  if (checkApiVersion(version.value)._tag === "Err")
    return err(versionFailure(origin, version.value));
  return ok(client);
};

// Binding a folder to a vault ------------------------------------------------

const bind = async (
  deps: CliDeps,
  folder: string,
  server: string | undefined,
  vault: string | undefined,
  create: string | undefined,
): AsyncResult<Binding, Failure> => {
  const origin = originOf(server);
  if (origin._tag === "Err") return origin;
  const client = await connect(deps, origin.value);
  if (client._tag === "Err") return client;

  let chosen: VaultSummary | undefined;
  if (create !== undefined) {
    const created = await client.value.createVault(create);
    if (created._tag === "Err") {
      return err(
        created.error._tag === "VaultNameTaken"
          ? new Failure(`${origin.value} 上已經有叫「${create}」的筆記庫。`)
          : describeRequestError(origin.value, created.error),
      );
    }
    chosen = created.value;
  } else {
    const vaults = await client.value.listVaults();
    if (vaults._tag === "Err") return err(describeRequestError(origin.value, vaults.error));
    if (vault !== undefined) {
      chosen =
        vaults.value.find((v) => v.id === vault) ?? vaults.value.find((v) => v.name === vault);
      if (chosen === undefined) {
        return err(new Failure(`${origin.value} 上找不到筆記庫「${vault}」，或這個授權碰不到它。`));
      }
    } else {
      if (vaults.value.length === 0)
        return err(new Failure(`這個授權在 ${origin.value} 上碰不到任何筆記庫。`));
      const index = await deps.choose(
        "要綁定哪個筆記庫？",
        vaults.value.map((v) => v.name),
      );
      chosen = index === undefined ? undefined : vaults.value[index];
      if (chosen === undefined) return err(new Failure("沒有選筆記庫。"));
    }
  }
  const binding = { server: origin.value, vault: chosen.id };
  const saved = await deps.store.saveBinding(folder, binding);
  if (saved._tag === "Err")
    return err(new Failure(`寫不了 ${saved.error.file}：${String(saved.error.cause)}`));
  deps.stdout(`已把 ${folder} 綁到 ${origin.value} 的「${chosen.name}」`);
  return ok(binding);
};

/** `result`, its error described for the user by `describe`. */
const orFail = <T, E>(result: Result<T, E>, describe: (error: E) => Failure): Result<T, Failure> =>
  result._tag === "Ok" ? result : err(describe(result.error));

/** The vault `folder` is bound to. */
const boundTo = async (deps: CliDeps, folder: string): AsyncResult<Binding, Failure> => {
  const binding = await deps.store.loadBinding(folder);
  if (binding._tag === "Err") return err(new Failure(`讀不了 ${binding.error.file}。`));
  return binding.value === undefined
    ? err(new Failure(`${folder} 還沒綁定筆記庫，請先執行 kushi init 或 kushi import。`))
    : ok(binding.value);
};

/** The folder's binding, its server signed in, and its local side. */
const open = (
  deps: CliDeps,
  folder: string,
): AsyncResult<
  { binding: Binding; vault: ServerVault; local: LocalFolder; state: SyncState },
  Failure
> =>
  gen(async function* () {
    const binding = yield* await boundTo(deps, folder);
    const client = yield* await connect(deps, binding.server);
    const state = yield* orFail(
      await deps.store.loadState(folder),
      (error) => new Failure(`讀不了 ${error.file}。`),
    );
    const local = yield* orFail(
      await deps.openFolder(folder, { platform: deps.platform, caseSensitive: deps.caseSensitive }),
      () => new Failure(`讀寫不了 ${folder}。`),
    );
    return { binding, vault: client.vault(binding.vault), local, state };
  });

// Syncing --------------------------------------------------------------------

const report = (deps: CliDeps, done: MirrorReport) => {
  const counts = [
    ["上傳", done.uploaded.length],
    ["下載", done.downloaded.length],
    ["刪除伺服器上的", done.deletedOnServer.length],
    ["刪除本機的", done.deletedLocally.length],
    ["在伺服器上搬移", done.movedOnServer.length],
    ["在本機搬移", done.movedLocally.length],
  ] as const;
  const changed = counts
    .filter(([, count]) => count > 0)
    .map(([what, count]) => `${what} ${count} 個`);
  deps.stdout(changed.length === 0 ? "已同步，沒有變更" : `已同步：${changed.join("、")}`);
  for (const copy of done.conflictCopies)
    deps.stdout(`兩邊都改過，本機的版本另存成衝突副本：${copy}`);
  for (const skipped of done.skipped) deps.stderr(describeSkip(skipped));
};

/** The longest wait before connecting to the server again. */
const MAX_RECONNECT_WAIT_MS = 60_000;

const syncFolder = async (
  deps: CliDeps,
  folder: string,
  watch: boolean,
  intervalMs: number,
): AsyncResult<void, Failure> => {
  const opened = await open(deps, folder);
  if (opened._tag === "Err") return opened;
  const { binding, vault, local } = opened.value;
  let state = opened.value.state;

  const once = (): AsyncResult<void, Failure> =>
    gen(async function* () {
      const done = yield* orFail(
        await syncMirror({ local, remote: vault, base: state.base, now: deps.now }),
        (error) => describeMirrorError(binding.server, error),
      );
      state = { cursor: done.cursor, base: done.base, skipped: done.skipped };
      yield* orFail(
        await deps.store.saveState(folder, state),
        (error) => new Failure(`寫不了 ${error.file}。`),
      );
      report(deps, done);
    });

  const first = await once();
  if (first._tag === "Err" || !watch) return first;

  // Watching: the server pushes its changes, and the local folder is looked
  // at every interval; something new on either side syncs again. A
  // connection that drops is made again from the cursor, catching up.
  const stopped = () => deps.signal?.aborted === true;
  let pushed = false;
  let refused: RequestError | undefined;
  /** The server no longer knows the cursor: sync from scratch, then follow from the new one. */
  let expired = false;
  let wake = () => {};
  const follow = () =>
    followChanges(
      vault,
      state.cursor ?? panic("A sync that worked gives a cursor."),
      (changes) => {
        if (changes.changes.length === 0) return;
        pushed = true;
        wake();
      },
      {
        wait: (attempt) =>
          deps.sleep(Math.min(1000 * 2 ** attempt, MAX_RECONNECT_WAIT_MS), deps.signal),
        failed: (error) => {
          if (error._tag === "CursorExpired") expired = true;
          else refused = error;
          wake();
        },
      },
    );
  let unfollow = follow();
  const fingerprint = async (): Promise<string | undefined> => {
    const listed = await local.list();
    if (listed._tag === "Err") return undefined;
    return listed.value
      .map((entry) => (entry.kind === "file" ? `${entry.path}\0${entry.hash}` : entry.path))
      .toSorted()
      .join("\n");
  };
  try {
    let lastLocal = await fingerprint();
    // The folder as it was at the last look, while it is still changing.
    // A sync waits until two looks in a row see the same folder: a folder
    // moved one file at a time is then one folder move, not one per file.
    let settling: string | undefined;
    let remoteWaiting = false;
    while (!stopped()) {
      if (!pushed && refused === undefined && !expired) {
        const woken = new AbortController();
        const stop = () => woken.abort();
        wake = stop;
        deps.signal?.addEventListener("abort", stop);
        await deps.sleep(intervalMs, woken.signal);
        deps.signal?.removeEventListener("abort", stop);
      }
      if (stopped()) break;
      if (refused !== undefined) return err(describeRequestError(binding.server, refused));
      if (expired) {
        expired = false;
        const synced = await once();
        if (synced._tag === "Err") return synced;
        lastLocal = await fingerprint();
        unfollow();
        unfollow = follow();
        continue;
      }
      remoteWaiting ||= pushed;
      pushed = false;
      const seen = await fingerprint();
      if (seen !== lastLocal && seen !== settling) {
        settling = seen;
        continue;
      }
      if (!remoteWaiting && seen === lastLocal) continue;
      remoteWaiting = false;
      settling = undefined;
      const synced = await once();
      if (synced._tag === "Err") return synced;
      lastLocal = await fingerprint();
    }
    return ok(undefined);
  } finally {
    unfollow();
  }
};

const status = async (deps: CliDeps, folder: string): AsyncResult<void, Failure> => {
  const opened = await open(deps, folder);
  if (opened._tag === "Err") return opened;
  const { binding, vault, local, state } = opened.value;
  deps.stdout(`${folder} 綁定 ${binding.server} 的筆記庫 ${binding.vault}`);
  const excluded = await excludedOnServer(local, vault);
  if (excluded._tag === "Err") return err(describeMirrorError(binding.server, excluded.error));
  if (excluded.value.length > 0) {
    deps.stdout("已排除，但伺服器上還有（kushi prune-ignored 會把它們移進伺服器的垃圾桶）：");
    for (const file of excluded.value) deps.stdout(`  ${file.path}`);
  }
  if (state.skipped.length > 0) {
    deps.stdout("上次同步略過：");
    for (const skipped of state.skipped) deps.stdout(`  ${describeSkip(skipped)}`);
  }
  return ok(undefined);
};

const prune = async (deps: CliDeps, folder: string): AsyncResult<void, Failure> => {
  const opened = await open(deps, folder);
  if (opened._tag === "Err") return opened;
  const { binding, vault, local } = opened.value;
  const pruned = await pruneExcludedOnServer(local, vault);
  if (pruned._tag === "Err") return err(describeMirrorError(binding.server, pruned.error));
  for (const path of pruned.value) deps.stdout(`已移進伺服器的垃圾桶：${path}`);
  if (pruned.value.length === 0) deps.stdout("伺服器上沒有被排除的檔案");
  return ok(undefined);
};

// Searching ------------------------------------------------------------------

/** Searches the notes of the vault `folder` is bound to, on its server. */
const search = (deps: CliDeps, folder: string, query: string): AsyncResult<void, Failure> =>
  gen(async function* () {
    const { server, vault } = yield* await boundTo(deps, folder);
    const client = yield* await connect(deps, server);
    const found = yield* orFail(await client.vault(vault).search(query), (error) =>
      describeRequestError(server, error),
    );
    if (found.length === 0) {
      deps.stdout(`找不到「${query}」`);
      return;
    }
    deps.stdout(
      found
        .flatMap((hit) => [
          `${hit.path}（${hit.count} 處）`,
          ...hit.matches.map((match) => `  ${match.line}: ${match.text}`),
        ])
        .join("\n"),
    );
  });
