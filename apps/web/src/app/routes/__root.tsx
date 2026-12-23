import { createRootRouteWithContext, Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useContext, useEffect, useState } from "react";
import "../styles/fonts.css";
import "../styles/tokens.css";
import "../styles/base.css";
import "../styles/vault.css";
import "../styles/notice.css";
import "../styles/shell.css";
import "../styles/bottom-sheet.css";
import "../styles/phone.css";
import "../styles/keyboard.css";
import "../styles/touch.css";
import { type OfflineAccess, placeOf, remoteOf } from "../../adapters/remote-vault.ts";
import type { VaultList, VaultStart } from "../../adapters/vault-source.ts";
import { type AutosaveGroup, createAutosaveGroup } from "@kushi/core/core/saving/index.ts";
import type { Vault } from "@kushi/core/core/vault/index.ts";
import { match, unreachable } from "@kushi/core/lib/result/index.ts";
import type { Capabilities } from "@kushi/core/sync/capabilities.ts";
import type { AppRouterContext } from "../router.tsx";
import { useBackCloses } from "../shell/back-closes.ts";
import { usePhoneLayout } from "../shell/phone-layout.ts";
import { useVisibleArea } from "../shell/visible-area.ts";
import { VaultShell } from "../shell/vault-shell.tsx";
import type { Startup } from "../startup.ts";
import { NewTaskNeedsVault } from "../tasks/new-task-needs-vault.tsx";
import {
  createTaskStore,
  type TaskStore,
  TaskStoreContext,
  useTasksOnComingBack,
} from "../tasks/task-store.ts";
import { ThemeToggle } from "../theme/theme-toggle.tsx";
import { runningBuild } from "../update/running-build.ts";
import { UpdateBar } from "../update/update-bar.tsx";
import { UpdaterContext } from "../update/update-context.ts";
import { VersionPanel } from "../update/version-panel.tsx";
import { createNotices, type Notices, NoticesContext } from "../notice/notices.ts";
import { type ComingBack, ComingBackContext, createComingBack } from "../vault/coming-back.ts";
import { CapabilitiesContext } from "../vault/vault-context.ts";
import {
  createNotePreviews,
  type NotePreviews,
  NotePreviewsContext,
} from "../vault/note-previews.ts";
import { createMoves, type Moves, MovesContext } from "../vault/moves.ts";
import { createOpenNotes, type OpenNotes } from "../vault/open-notes.ts";
import {
  createRecentNotes,
  RecentNotesContext,
  type RecentNotesStore,
} from "../vault/recent-notes.ts";
import { SavingContext } from "../vault/saving-context.ts";
import { VaultListScreen } from "../vault/vault-list.tsx";
import {
  createVaultListing,
  type VaultListing,
  VaultListingContext,
} from "../vault/vault-listing.ts";

const NotFound = () => (
  <>
    <h1>找不到這個頁面</h1>
    <p>
      <Link to="/">回到首頁</Link>
    </p>
  </>
);

/** An open vault, with the autosaves of its open notes and the notices about them. */
type OpenVault = {
  readonly _tag: "Ready";
  readonly vault: Vault;
  readonly capabilities: Capabilities;
  readonly autosaves: AutosaveGroup;
  readonly notices: Notices;
  readonly listing: VaultListing;
  readonly previews: NotePreviews;
  readonly comingBack: ComingBack;
  readonly openNotes: OpenNotes;
  readonly recentNotes: RecentNotesStore;
  readonly moves: Moves;
  readonly tasks: TaskStore;
  /** 離線存取 chosen in the vault list, applied once the vault is open. */
  readonly applying?: OfflineAccess;
};

/** The vault list, and what went wrong opening a vault from it, if anything. */
type ListShown = {
  readonly _tag: "List";
  readonly list: VaultList;
  readonly problem?: string | undefined;
  /** The vault open before, from 切換筆記庫…; undefined when the app started here. */
  readonly before?: OpenVault | undefined;
};

/** `Starting`: until the source has answered. */
type VaultState = ListShown | OpenVault | { readonly _tag: "Starting" };

/** What an open vault takes from the router's context. */
type VaultContext = Pick<AppRouterContext, "clock" | "thumbnailCache" | "diagnostics">;

const openVault = (
  vault: Vault,
  { clock, thumbnailCache, diagnostics }: VaultContext,
  capabilities: Capabilities = {},
  applying?: OfflineAccess,
): OpenVault => {
  diagnostics.openVault(placeOf(vault));
  const listing = createVaultListing(vault);
  const autosaves = createAutosaveGroup();
  const notices = createNotices(clock);
  return {
    _tag: "Ready",
    ...(applying === undefined ? {} : { applying }),
    vault,
    capabilities,
    autosaves,
    notices,
    listing,
    previews: createNotePreviews(vault, listing, capabilities, { clock, thumbnailCache }),
    comingBack: createComingBack(),
    openNotes: createOpenNotes(),
    recentNotes: createRecentNotes(vault.name),
    moves: createMoves(),
    tasks: createTaskStore({ vault, clock, autosaves, notices }),
  };
};

/** Where the source starts: the vault opened last time, or the list. */
const shown = (start: VaultStart, context: VaultContext): VaultState =>
  start._tag === "Ready" ? openVault(start.vault, context, start.capabilities) : start;

/**
 * Writes the open vault's notes at once when the page is hidden, and has
 * the browser confirm leaving while a change is not written.
 */
const useSaveOnLeaving = (autosaves: AutosaveGroup | undefined) => {
  useEffect(() => {
    if (autosaves === undefined) return undefined;
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") void autosaves.flush();
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (autosaves.pending()) event.preventDefault();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [autosaves]);
};

/**
 * Brings the file tree and the open notes up to date with the vault when
 * the window gets focus back or the tab shows again.
 */
const useCheckOnComingBack = (comingBack: ComingBack | undefined) => {
  useEffect(() => {
    if (comingBack === undefined) return undefined;
    const check = () => void comingBack.run();
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") check();
    };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [comingBack]);
};

/**
 * Lists the open vault as it opens, and again whenever the person comes
 * back to Kushi, before the open notes are checked.
 */
const useListing = (
  listing: VaultListing | undefined,
  comingBack: ComingBack | undefined,
  startup: Startup,
) => {
  useEffect(() => {
    if (listing === undefined || comingBack === undefined) return undefined;
    void listing.list().then(() => startup.listed(!listing.failed()));
    return comingBack.checkTree(listing.list);
  }, [listing, comingBack, startup]);
};

/**
 * Brings the file tree and the open notes up to date as the vault's adapter
 * tells of changes made elsewhere (即時推送), as coming back does. A change
 * told while a check runs has the check run again after it.
 */
const useLiveChanges = (
  watch: Capabilities["watch"] | undefined,
  comingBack: ComingBack | undefined,
) => {
  useEffect(() => {
    if (watch === undefined || comingBack === undefined) return undefined;
    let checking = false;
    let again = false;
    const check = async () => {
      if (checking) {
        again = true;
        return;
      }
      checking = true;
      do {
        again = false;
        await comingBack.run();
      } while (again);
      checking = false;
    };
    return watch(() => void check());
  }, [watch, comingBack]);
};

/** Each time the vault is listed, the recent notes it no longer holds go. */
const useRecentListed = (
  listing: VaultListing | undefined,
  recentNotes: RecentNotesStore | undefined,
) => {
  useEffect(() => {
    if (listing === undefined || recentNotes === undefined) return undefined;
    return listing.subscribe(() => {
      const files = listing.files();
      if (files !== undefined) recentNotes.listed(files);
    });
  }, [listing, recentNotes]);
};

/** The bottom-right corner until a vault is open; from then on the vault menu has both. */
const PageCorner = () => {
  const updater = useContext(UpdaterContext);
  return (
    <footer className="page-corner">
      <ThemeToggle />
      <VersionPanel {...runningBuild} updater={updater} />
    </footer>
  );
};

/** How long starting takes before it counts as stuck. */
const STUCK_AFTER_MS = 3000;

/**
 * Nothing while the app starts, which is mostly over at once; the corner when
 * it takes long, as 強制重設 there is the way out of an app that is stuck.
 */
const Starting = () => {
  const { clock } = Route.useRouteContext();
  const [stuck, setStuck] = useState(false);
  useEffect(() => clock.after(STUCK_AFTER_MS, () => setStuck(true)), [clock]);
  return stuck ? <PageCorner /> : null;
};

/** The writing screen once a vault is open, or the vault list until then. */
const Workspace = () => {
  // Taken apart: the context is a new object after each navigation, what is in it is not.
  const { vaultSource, clock, thumbnailCache, diagnostics, startup } = Route.useRouteContext();
  const router = useRouter();
  const navigate = useNavigate();
  const [state, setState] = useState<VaultState>({ _tag: "Starting" });
  // Bumped on each switch, so nothing shown for the last vault carries over.
  const [generation, setGeneration] = useState(0);
  const ready = state._tag === "Ready" ? state : undefined;
  const autosaves = ready?.autosaves;
  useVisibleArea();
  useSaveOnLeaving(autosaves);
  useCheckOnComingBack(ready?.comingBack);
  useRecentListed(ready?.listing, ready?.recentNotes);
  useListing(ready?.listing, ready?.comingBack, startup);
  useTasksOnComingBack(ready?.tasks, ready?.comingBack);
  useLiveChanges(ready?.capabilities.watch, ready?.comingBack);

  useEffect(() => {
    let live = true;
    void vaultSource.start().then((start) => {
      if (!live) return;
      const matched = router.matchRoute({ to: "/n/$" });
      const { _splat: note } = matched === false ? {} : matched;
      if (start._tag === "List") startup.listShown();
      else startup.vaultOpened(note);
      setState(shown(start, { clock, thumbnailCache, diagnostics }));
    });
    return () => {
      live = false;
    };
  }, [vaultSource, clock, thumbnailCache, diagnostics, startup, router]);
  const server = vaultSource.server;

  /** Shows the list again, as it stands now, saying `problem` if anything went wrong. */
  const showList = async (problem?: string) => {
    const list = await vaultSource.list();
    setState((last) => ({
      _tag: "List",
      list,
      problem,
      before: last._tag === "Ready" ? last : last._tag === "List" ? last.before : undefined,
    }));
  };

  // In the phone layout the list is over the vault open before, which back
  // returns to; a computer's back leaves the page, as it always has.
  const before = state._tag === "List" ? state.before : undefined;
  const phone = usePhoneLayout();
  useBackCloses(() => {
    if (before === undefined) return;
    // Applied already, when it was opened.
    const { applying: _applied, ...vault } = before;
    setState(vault);
  }, before !== undefined);

  /**
   * Switches to `vault`, once every change in the vault open now is written;
   * `beforeSwitch` runs between the two, e.g. to leave the last vault's note.
   * A change that cannot be written keeps the vault open now, with the
   * change and the notice that says it was not written. `applying` is
   * 離線存取 chosen in the list, applied once the vault is open.
   */
  const switchTo = async (
    vault: Vault,
    capabilities?: Capabilities,
    beforeSwitch?: () => Promise<void>,
    applying?: OfflineAccess,
  ) => {
    await autosaves?.flush();
    if (autosaves?.pending() === true) return;
    await beforeSwitch?.();
    setState(openVault(vault, { clock, thumbnailCache, diagnostics }, capabilities, applying));
    setGeneration((count) => count + 1);
  };

  /** 開啟電腦上的目錄 on the vault list: the folder picked opens as the vault. */
  const open = async () => {
    const opened = await vaultSource.open();
    await match(opened, {
      Ok: async ({ value }) => {
        if (value._tag === "Opened") await switchTo(value.vault);
      },
      // The picker could not open; the screen stays as it was, to try again.
      Err: async () => undefined,
    });
  };

  /**
   * 切換筆記庫…: the list, once every change in the vault open now is
   * written, at `/`, since the next vault's notes are not this one's.
   */
  const switchVault = async () => {
    await autosaves?.flush();
    if (autosaves?.pending() === true) return;
    await navigate({ to: "/" });
    await showList();
  };

  const openFolder = async (list: VaultList, id: string) => {
    const opened = await vaultSource.openFolder(id);
    switch (opened._tag) {
      case "Resumed":
        await switchTo(opened.vault);
        return;
      // Refused: the screen stays as it was, to ask again.
      case "Denied":
        return;
      case "Gone": {
        const name = list.folders.find((folder) => folder.id === id)?.name ?? "";
        await showList(`找不到電腦上的「${name}」目錄，可能已經被刪除或搬走。`);
        return;
      }
      default:
        unreachable(opened);
    }
  };

  switch (state._tag) {
    case "Starting":
      return <Starting />;
    case "List":
      return (
        <>
          <VaultListScreen
            list={state.list}
            problem={state.problem}
            onOpenFolder={(id) => void openFolder(state.list, id)}
            onPickFolder={() => void open()}
            {...(server === undefined
              ? {}
              : {
                  server: {
                    signIn: server,
                    onChoose: (summary) =>
                      void server
                        .choose(summary)
                        .then(({ vault, capabilities }) => switchTo(vault, capabilities)),
                    onCreate: async (name) => {
                      const created = await server.create(name);
                      if (created._tag === "Err") return false;
                      await switchTo(created.value.vault, created.value.capabilities);
                      return true;
                    },
                    onSetOfflineAccess: (vault, access) => {
                      // A folder to pick, or 停止同步 to confirm: the vault opens and asks there.
                      if (access === "folder" || vault.offlineAccess === "folder") {
                        void server
                          .choose(vault)
                          .then((opened) =>
                            switchTo(opened.vault, opened.capabilities, undefined, access),
                          );
                        return;
                      }
                      server.setOfflineAccess(vault, access);
                      // Back goes to the vault as it was opened: it hears of it too.
                      const wasOpen = before === undefined ? undefined : remoteOf(before.vault);
                      if (phone && wasOpen?.vaultId === vault.id) wasOpen.setOfflineAccess(access);
                      void showList();
                    },
                    onRetry: () => void showList(),
                  },
                })}
          />
          <PageCorner />
          <NewTaskNeedsVault clock={clock} />
        </>
      );
    case "Ready":
      return (
        <SavingContext value={{ autosaves: state.autosaves, clock, openNotes: state.openNotes }}>
          <NoticesContext value={state.notices}>
            <VaultListingContext value={state.listing}>
              <NotePreviewsContext value={state.previews}>
                <ComingBackContext value={state.comingBack}>
                  <RecentNotesContext value={state.recentNotes}>
                    <MovesContext value={state.moves}>
                      <TaskStoreContext value={state.tasks}>
                        <CapabilitiesContext value={state.capabilities}>
                          <VaultShell
                            key={generation}
                            vault={state.vault}
                            onSwitch={(adapter) =>
                              void switchTo(adapter.vault, adapter.capabilities)
                            }
                            onSwitchVault={() => void switchVault()}
                            {...(state.applying === undefined ? {} : { applying: state.applying })}
                          />
                        </CapabilitiesContext>
                      </TaskStoreContext>
                    </MovesContext>
                  </RecentNotesContext>
                </ComingBackContext>
              </NotePreviewsContext>
            </VaultListingContext>
          </NoticesContext>
        </SavingContext>
      );
    default:
      return unreachable(state);
  }
};

const AppShell = () => {
  const updater = useContext(UpdaterContext);
  return (
    <>
      <Workspace />
      {updater !== undefined && <UpdateBar updater={updater} />}
    </>
  );
};

export const Route = createRootRouteWithContext<AppRouterContext>()({
  component: AppShell,
  notFoundComponent: NotFound,
});
