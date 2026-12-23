// The `kushi` command: signs in to Kushi servers and mirrors a vault on one
// into a local folder that Obsidian and git can open. Everything it touches
// outside (the servers, the clock, the terminal) comes in through `CliDeps`,
// so the tests run it from its commands against servers in memory.
import { basename, isAbsolute, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  type AsyncResult,
  err,
  fail,
  gen,
  mapError,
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
  settleSent,
  syncMirror,
  type UnsyncedFile,
} from "@kushi/core/sync/mirror.ts";
import { noSentChanges } from "@kushi/core/sync/sent-changes.ts";
import { nextRetryDelay } from "@kushi/core/sync/retry-delay.ts";
import { followChanges } from "@kushi/core/sync/follow-changes.ts";
import type { LocalFolder } from "@kushi/core/sync/local-folder.ts";
import type { SizeLimits } from "@kushi/core/sync/limits.ts";
import { checkApiVersion, type RequestError, type ServerVault } from "@kushi/core/sync/protocol.ts";
import type { VaultSummary } from "@kushi/core/sync/http-server-vault.ts";
import type { SyncRun, SyncTrigger } from "@kushi/core/sync/sync-log.ts";
import { type CliDiagnostics, noSyncDiagnostics } from "./diagnostics.ts";
import {
  BadInterval,
  BadOptions,
  type CliError,
  describe,
  fromLoginError,
  fromMirrorError,
  fromRequestError,
  fromRevokeError,
  describeUnsynced,
  Incompatible,
  MissingArgument,
  NotAllSynced,
  NoVaultChosen,
  NoVaults,
  NotAUrl,
  NotBound,
  NotRevoked,
  NotSignedIn,
  type RevokeFailure,
  TokensUnreadable,
  UnknownCommand,
  VaultNameExists,
  VaultNotFound,
} from "./errors.ts";
import type { OpenFolder } from "./node-folder.ts";
import type { Authenticator, OpenServer, ServerClient, Tokens } from "./server.ts";
import type { Binding, CliStore, StoreFailed, SyncState } from "./store.ts";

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
  /** The size limits a file is held to before it is sent; every deployment's by default. */
  readonly limits?: SizeLimits;
  /** Stops `kushi sync --watch`. */
  readonly signal?: AbortSignal;
  /** Records the syncs in the Diagnostic Log (診斷紀錄); without it nothing is recorded. */
  readonly diagnostics?: CliDiagnostics;
};

const USAGE = `用法：
  kushi login <伺服器網址>
  kushi logout <伺服器網址>
  kushi init <目錄> --server <伺服器網址> [--vault <筆記庫>]
  kushi import <目錄> --server <伺服器網址> (--vault <筆記庫> | --create <名稱>)
  kushi sync [--watch] [--interval <秒>]
  kushi status
  kushi prune-ignored
  kushi search <文字>

結束代碼：
  0  成功
  1  其他失敗，要有人看訊息
  2  用法錯誤
  3  要重新登入或重新授權
  4  連不上伺服器或伺服器出錯，可以稍後重試
  5  版本不相容，要更新 kushi 或伺服器`;

const originOf = (url: string | undefined): Result<string, MissingArgument | NotAUrl> => {
  if (url === undefined) return err(new MissingArgument("serverUrl"));
  const parsed = tryCatch(
    () => new URL(url),
    () => new NotAUrl(url),
  );
  if (parsed._tag === "Err") return parsed;
  return /^https?:$/.test(parsed.value.protocol) ? ok(parsed.value.origin) : err(new NotAUrl(url));
};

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
  try {
    const result = await run(argv, deps);
    if (result._tag === "Ok") return 0;
    const { message, code } = describe(result.error);
    deps.stderr(code === 2 ? `${message}\n\n${USAGE}` : message);
    return code;
  } finally {
    // Last, so that the user has read how it went by then.
    await deps.diagnostics?.finish();
  }
};

const run = (argv: readonly string[], deps: CliDeps): AsyncResult<void, CliError> =>
  gen(async function* () {
    const { positionals, values } = yield* tryCatch(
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
      (cause) => new BadOptions(cause),
    );
    const [command, target] = positionals;
    const folderAt = (dir: string) => (isAbsolute(dir) ? dir : resolve(deps.cwd, dir));

    switch (command) {
      case "login":
        return yield* await login(deps, target);
      case "logout":
        return yield* await logout(deps, target);
      case "init": {
        if (target === undefined) return yield* fail(new MissingArgument("folder"));
        yield* await bind(deps, folderAt(target), values.server, values.vault, undefined);
        return undefined;
      }
      case "import": {
        if (target === undefined) return yield* fail(new MissingArgument("folder"));
        if (values.vault === undefined && values.create === undefined) {
          return yield* fail(new MissingArgument("vaultOrCreate"));
        }
        const folder = folderAt(target);
        yield* await bind(deps, folder, values.server, values.vault, values.create);
        return yield* await syncFolder(deps, folder, false, 0);
      }
      case "sync": {
        const interval = values.interval ?? "10";
        const seconds = Number(interval);
        if (!Number.isFinite(seconds) || seconds <= 0) {
          return yield* fail(new BadInterval(interval));
        }
        return yield* await syncFolder(deps, deps.cwd, values.watch === true, seconds * 1000);
      }
      case "status":
        return yield* await status(deps, deps.cwd);
      case "prune-ignored":
        return yield* await prune(deps, deps.cwd);
      case "search":
        if (target === undefined || target === "") return yield* fail(new MissingArgument("query"));
        return yield* await search(deps, deps.cwd, target);
      case undefined:
        deps.stdout(USAGE);
        return undefined;
      default:
        return yield* fail(new UnknownCommand(command));
    }
  });

// Signing in -----------------------------------------------------------------

const login = (deps: CliDeps, url: string | undefined): AsyncResult<void, CliError> =>
  gen(async function* () {
    const origin = yield* originOf(url);
    const tokens = yield* mapError(await deps.auth.login(origin), (error) =>
      fromLoginError(origin, error),
    );
    yield* await deps.store.saveTokens(origin, tokens);
    deps.stdout(`已登入 ${origin}`);
  });

const logout = (deps: CliDeps, url: string | undefined): AsyncResult<void, CliError> =>
  gen(async function* () {
    const origin = yield* originOf(url);
    const loaded = await deps.store.loadTokens(origin);
    if (loaded._tag === "Ok" && loaded.value === undefined) {
      deps.stdout(`沒有登入 ${origin}`);
      return;
    }
    // Unreadable tokens are deleted all the same; only the server can't be told.
    const revoked: Result<unknown, RevokeFailure> =
      loaded._tag === "Err" || loaded.value === undefined
        ? loaded
        : mapError(await deps.auth.revoke(origin, loaded.value), (error) =>
            fromRevokeError(origin, error),
          );
    yield* await deps.store.deleteTokens(origin);
    yield* mapError(revoked, (reason) => new NotRevoked(origin, reason));
    deps.stdout(`已登出 ${origin}，授權已撤銷`);
  });

/** Why a server could not be connected to. */
type ConnectError = NotSignedIn | TokensUnreadable | Incompatible | RequestError;

/**
 * The server at `origin`, signed in, after checking it speaks a protocol
 * version this CLI does. Then `signedInWith` is told how to see the access
 * token in use, undefined once it has run out: looking never refreshes it.
 */
const reach = (
  deps: CliDeps,
  origin: string,
  signedInWith?: (accessToken: () => string | undefined) => void,
): AsyncResult<ServerClient, ConnectError> =>
  gen(async function* () {
    const loaded = yield* mapError(
      await deps.store.loadTokens(origin),
      (error) => new TokensUnreadable(origin, error.file, error.cause),
    );
    if (loaded === undefined) return yield* fail(new NotSignedIn(origin));
    let tokens: Tokens = loaded;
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
            // old refresh token already rotated away. Not an error: the
            // command itself works.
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
    const version = yield* await client.apiVersion();
    yield* mapError(checkApiVersion(version), () => new Incompatible(origin, version));
    signedInWith?.(() =>
      tokens.expiresAt !== undefined && tokens.expiresAt <= deps.now().getTime()
        ? undefined
        : tokens.accessToken,
    );
    return client;
  });

const connect = async (deps: CliDeps, origin: string): AsyncResult<ServerClient, CliError> =>
  mapError(await reach(deps, origin), (error) => fromSyncError(origin, error));

/** An error of the command's own as it is, and one of a server or a folder as the CLI tells it. */
const fromSyncError = (
  origin: string,
  error: ConnectError | MirrorError | StoreFailed,
  vault?: string,
): CliError => {
  if (
    error._tag === "NotSignedIn" ||
    error._tag === "TokensUnreadable" ||
    error._tag === "Incompatible" ||
    error._tag === "StoreFailed"
  ) {
    return error;
  }
  return fromMirrorError(origin, error, vault);
};

// Binding a folder to a vault ------------------------------------------------

const bind = (
  deps: CliDeps,
  folder: string,
  server: string | undefined,
  vault: string | undefined,
  create: string | undefined,
): AsyncResult<Binding, CliError> =>
  gen(async function* () {
    const origin = yield* originOf(server);
    const client = yield* await connect(deps, origin);
    const chosen =
      create === undefined
        ? yield* await pickVault(deps, origin, client, vault)
        : yield* mapError(await client.createVault(create), (error) =>
            error._tag === "VaultNameTaken"
              ? new VaultNameExists(origin, create)
              : fromRequestError(origin, error),
          );
    const binding = { server: origin, vault: chosen.id };
    yield* await deps.store.saveBinding(folder, binding);
    deps.stdout(`已把 ${folder} 綁到 ${origin} 的「${chosen.name}」`);
    return binding;
  });

/** The vault named or with the ID `vault`; when not given, the one the user chooses. */
const pickVault = (
  deps: CliDeps,
  origin: string,
  client: ServerClient,
  vault: string | undefined,
): AsyncResult<VaultSummary, CliError> =>
  gen(async function* () {
    const vaults = yield* mapError(await client.listVaults(), (error) =>
      fromRequestError(origin, error),
    );
    if (vault !== undefined) {
      const named = vaults.find((v) => v.id === vault) ?? vaults.find((v) => v.name === vault);
      return named ?? (yield* fail(new VaultNotFound(origin, vault)));
    }
    if (vaults.length === 0) return yield* fail(new NoVaults(origin));
    const index = await deps.choose(
      "要綁定哪個筆記庫？",
      vaults.map((v) => v.name),
    );
    const chosen = index === undefined ? undefined : vaults[index];
    return chosen ?? (yield* fail(new NoVaultChosen()));
  });

/** The vault `folder` is bound to. */
const boundTo = (deps: CliDeps, folder: string): AsyncResult<Binding, CliError> =>
  gen(async function* () {
    const binding = yield* await deps.store.loadBinding(folder);
    return binding ?? (yield* fail(new NotBound(folder)));
  });

/** The folder's binding, its server signed in, and its local side. */
const open = (
  deps: CliDeps,
  folder: string,
): AsyncResult<
  { binding: Binding; vault: ServerVault; local: LocalFolder; state: SyncState },
  CliError
> =>
  gen(async function* () {
    const binding = yield* await boundTo(deps, folder);
    const client = yield* await connect(deps, binding.server);
    const state = yield* await deps.store.loadState(folder);
    const local = yield* await deps.openFolder(folder, {
      platform: deps.platform,
      caseSensitive: deps.caseSensitive,
    });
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
  // With files left out (listed on stderr), nothing changing is not everything synced.
  const unchanged = done.unsynced.length === 0 ? "已同步，沒有變更" : "沒有變更";
  deps.stdout(changed.length === 0 ? unchanged : `已同步：${changed.join("、")}`);
  for (const copy of done.conflictCopies)
    deps.stdout(`兩邊都改過，本機的版本另存成衝突副本：${copy}`);
  for (const skipped of done.skipped) deps.stderr(describeSkip(skipped));
};

/** The longest wait before connecting to the server again. */
const MAX_RECONNECT_WAIT_MS = 60_000;

const syncFolder = (
  deps: CliDeps,
  folder: string,
  watch: boolean,
  intervalMs: number,
): AsyncResult<void, CliError> =>
  gen(async function* () {
    const binding = yield* await boundTo(deps, folder);
    const { log, elapsed, ...diagnostics } =
      (await deps.diagnostics?.open(binding)) ?? noSyncDiagnostics;
    const sent = noSentChanges();

    /** What is synced: the vault on its server, as the sync `told` asks it, and the folder. */
    type Sides = {
      readonly serverFor: (told?: SyncRun) => ServerVault;
      readonly local: LocalFolder;
      state: SyncState;
    };
    let connected = false;
    /** Opens both sides, the server first. */
    const openSides = (
      told: SyncRun,
    ): AsyncResult<Sides, ConnectError | MirrorError | StoreFailed> =>
      gen(async function* () {
        const client = yield* await reach(deps, binding.server, diagnostics.signedInWith);
        connected = true;
        told.step("readState");
        const state = yield* await deps.store.loadState(folder);
        const local = yield* await deps.openFolder(folder, {
          platform: deps.platform,
          caseSensitive: deps.caseSensitive,
        });
        const serverFor = (sync?: SyncRun) =>
          client.vault(binding.vault, (fetch) => diagnostics.fetch(fetch, sync));
        return { serverFor, local, state };
      });

    const syncSides = (
      sides: Sides,
      told: SyncRun,
    ): AsyncResult<MirrorReport, MirrorError | StoreFailed> =>
      gen(async function* () {
        const { local, state } = sides;
        const done = yield* await syncMirror({
          local,
          remote: sides.serverFor(told),
          run: told,
          base: state.base,
          now: deps.now,
          reports: state.reports,
          unsentConflictCopies: state.unsentConflictCopies,
          sent,
          folderName: basename(resolve(folder)),
          ...(deps.limits === undefined ? {} : { limits: deps.limits }),
        });
        sides.state = {
          cursor: done.cursor,
          base: done.base,
          skipped: done.skipped,
          reports: done.reports,
          unsentConflictCopies: done.unsentConflictCopies,
          modifiedAt: done.modifiedAt,
        };
        told.step("saveState");
        yield* await deps.store.saveState(folder, sides.state);
        return done;
      });

    /** Runs `sync`, asked for by `triggers`, and has the Diagnostic Log told how it went. */
    const asSync = async <T>(
      triggers: Iterable<SyncTrigger>,
      sync: (told: SyncRun) => AsyncResult<T, ConnectError | MirrorError | StoreFailed>,
    ): AsyncResult<T, CliError> => {
      const told = log.start(triggers);
      told.begin({ scope: "full", triggers: [] });
      return mapError(await told.until(sync(told)), (error) =>
        fromSyncError(binding.server, error, connected ? binding.vault : undefined),
      );
    };
    const tell = (done: MirrorReport): MirrorReport => {
      settleSent(sent, done);
      report(deps, done);
      return done;
    };

    const { sides, first } = yield* await asSync(["open"], (told) =>
      gen(async function* () {
        const opened = yield* await openSides(told);
        return { sides: opened, first: yield* await syncSides(opened, told) };
      }),
    );
    const { local } = sides;
    tell(first);
    const once = async (triggers: Iterable<SyncTrigger>): AsyncResult<MirrorReport, CliError> => {
      const done = await asSync(triggers, (told) => syncSides(sides, told));
      return done._tag === "Ok" ? ok(tell(done.value)) : done;
    };
    if (!watch) {
      if (first.unsynced.length > 0) yield* fail(new NotAllSynced(first.unsynced));
      return;
    }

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
        sides.serverFor(),
        sides.state.cursor ?? panic("A sync that worked gives a cursor."),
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

    // Files too large are told of once, and again only once they change:
    // their hash when last told of, by path.
    let toldTooLarge = new Map<string, string>();
    /** The files the server failed on are due to be tried again. */
    let retryDue = false;
    let retryDelay: number | undefined;
    let cancelRetry = () => {};
    /** Tells of the files a sync in the watch left unsynced, and plans trying again. */
    const afterSync = async (unsynced: readonly UnsyncedFile[]) => {
      const listed = await local.list();
      const hashes = new Map<string, string>(
        listed._tag === "Ok"
          ? listed.value.flatMap((entry) =>
              entry.kind === "file" ? [[entry.path, entry.hash]] : [],
            )
          : [],
      );
      const tooLarge = new Map(
        unsynced
          .filter((file) => file.reason._tag === "TooLarge")
          .map((file) => [file.path, hashes.get(file.path) ?? ""]),
      );
      const news = unsynced.filter(
        (file) =>
          file.reason._tag !== "TooLarge" ||
          toldTooLarge.get(file.path) !== tooLarge.get(file.path),
      );
      toldTooLarge = tooLarge;
      if (news.length > 0) deps.stderr(describeUnsynced(news));

      cancelRetry();
      retryDue = false;
      retryDelay = nextRetryDelay(
        retryDelay,
        unsynced.some((file) => file.reason._tag === "ServerFailed"),
      );
      if (retryDelay === undefined) return;
      const timer = new AbortController();
      cancelRetry = () => timer.abort();
      void deps.sleep(retryDelay, timer.signal).then(() => {
        if (timer.signal.aborted) return;
        retryDue = true;
        wake();
      });
    };
    await afterSync(first.unsynced);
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
      /** What asked for the next sync. */
      const asking = new Set<SyncTrigger>();
      while (!stopped()) {
        if (!pushed && !retryDue && refused === undefined && !expired) {
          const woken = new AbortController();
          const stop = () => woken.abort();
          wake = stop;
          deps.signal?.addEventListener("abort", stop);
          await deps.sleep(intervalMs, woken.signal);
          deps.signal?.removeEventListener("abort", stop);
        }
        if (stopped()) break;
        if (refused !== undefined) {
          yield* fail(fromRequestError(binding.server, refused, binding.vault));
        }
        if (expired) {
          expired = false;
          await afterSync((yield* await once(["cursorExpired"])).unsynced);
          lastLocal = await fingerprint();
          unfollow();
          unfollow = follow();
          continue;
        }
        remoteWaiting ||= pushed || retryDue;
        if (pushed) asking.add("push");
        if (retryDue) asking.add("retry");
        pushed = false;
        const lookedAt = elapsed();
        const seen = await fingerprint();
        const news = seen !== lastLocal && seen !== settling;
        log.looked("look", elapsed() - lookedAt, news);
        if (news) {
          settling = seen;
          continue;
        }
        if (!remoteWaiting && seen === lastLocal) continue;
        remoteWaiting = false;
        settling = undefined;
        if (seen !== lastLocal) asking.add("look");
        const done = yield* await once(asking);
        asking.clear();
        await afterSync(done.unsynced);
        lastLocal = await fingerprint();
      }
    } finally {
      cancelRetry();
      unfollow();
    }
  });

const status = (deps: CliDeps, folder: string): AsyncResult<void, CliError> =>
  gen(async function* () {
    const { binding, vault, local, state } = yield* await open(deps, folder);
    deps.stdout(`${folder} 綁定 ${binding.server} 的筆記庫 ${binding.vault}`);
    const excluded = yield* mapError(await excludedOnServer(local, vault), (error) =>
      fromMirrorError(binding.server, error, binding.vault),
    );
    if (excluded.length > 0) {
      deps.stdout("已排除，但伺服器上還有（kushi prune-ignored 會把它們移進伺服器的垃圾桶）：");
      for (const file of excluded) deps.stdout(`  ${file.path}`);
    }
    if (state.skipped.length > 0) {
      deps.stdout("上次同步略過：");
      for (const skipped of state.skipped) deps.stdout(`  ${describeSkip(skipped)}`);
    }
  });

const prune = (deps: CliDeps, folder: string): AsyncResult<void, CliError> =>
  gen(async function* () {
    const { binding, vault, local } = yield* await open(deps, folder);
    const pruned = yield* mapError(await pruneExcludedOnServer(local, vault), (error) =>
      fromMirrorError(binding.server, error, binding.vault),
    );
    for (const path of pruned) deps.stdout(`已移進伺服器的垃圾桶：${path}`);
    if (pruned.length === 0) deps.stdout("伺服器上沒有被排除的檔案");
  });

// Searching ------------------------------------------------------------------

/** Searches the notes of the vault `folder` is bound to, on its server. */
const search = (deps: CliDeps, folder: string, query: string): AsyncResult<void, CliError> =>
  gen(async function* () {
    const { server, vault } = yield* await boundTo(deps, folder);
    const client = yield* await connect(deps, server);
    const found = yield* mapError(await client.vault(vault).search(query), (error) =>
      fromRequestError(server, error, vault),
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
