import { createRootRouteWithContext, Link, useNavigate } from "@tanstack/react-router";
import { useContext, useEffect, useState } from "react";
import "../styles/fonts.css";
import "../styles/tokens.css";
import "../styles/base.css";
import "../styles/vault.css";
import "../styles/notice.css";
import "../styles/shell.css";
import type { VaultStart } from "../../adapters/vault-source.ts";
import {
  type AutosaveGroup,
  type Clock,
  createAutosaveGroup,
} from "@kushi/core/core/saving/index.ts";
import type { Vault } from "@kushi/core/core/vault/index.ts";
import { match, unreachable } from "@kushi/core/lib/result/index.ts";
import type { Capabilities } from "@kushi/core/sync/capabilities.ts";
import type { AppRouterContext } from "../router.tsx";
import { VaultShell } from "../shell/vault-shell.tsx";
import { ThemeToggle } from "../theme/theme-toggle.tsx";
import { resetApp } from "../update/reset.ts";
import { UpdateBar } from "../update/update-bar.tsx";
import { UpdaterContext } from "../update/update-context.ts";
import { VersionPanel } from "../update/version-panel.tsx";
import { createNotices, type Notices, NoticesContext } from "../notice/notices.ts";
import { type ComingBack, ComingBackContext, createComingBack } from "../vault/coming-back.ts";
import { EmptyVault } from "../vault/empty-vault.tsx";
import { CapabilitiesContext } from "../vault/vault-context.ts";
import { ChooseServerVault, ServerConnect, troubleText } from "../vault/server-sign-in.tsx";
import { createOpenNotes, type OpenNotes } from "../vault/open-notes.ts";
import {
  createRecentNotes,
  RecentNotesContext,
  type RecentNotesStore,
} from "../vault/recent-notes.ts";
import { SavingContext } from "../vault/saving-context.ts";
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

const reloadPage = (): void => location.reload();

/** An open vault, with the autosaves of its open notes and the notices about them. */
type OpenVault = {
  readonly _tag: "Ready";
  readonly vault: Vault;
  readonly capabilities: Capabilities;
  readonly autosaves: AutosaveGroup;
  readonly notices: Notices;
  readonly listing: VaultListing;
  readonly comingBack: ComingBack;
  readonly openNotes: OpenNotes;
  readonly recentNotes: RecentNotesStore;
};

/** Until the source has answered, nothing is shown. */
type VaultState =
  | Exclude<VaultStart, { readonly _tag: "Ready" }>
  | OpenVault
  | { readonly _tag: "Starting" };

const openVault = (vault: Vault, clock: Clock, capabilities: Capabilities = {}): OpenVault => ({
  _tag: "Ready",
  vault,
  capabilities,
  autosaves: createAutosaveGroup(),
  notices: createNotices(clock),
  listing: createVaultListing(vault),
  comingBack: createComingBack(),
  openNotes: createOpenNotes(),
  recentNotes: createRecentNotes(vault.name),
});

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
const useListing = (listing: VaultListing | undefined, comingBack: ComingBack | undefined) => {
  useEffect(() => {
    if (listing === undefined || comingBack === undefined) return undefined;
    void listing.list();
    return comingBack.checkTree(listing.list);
  }, [listing, comingBack]);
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

/** The writing screen once a vault is open, or EmptyVault until then. */
const Workspace = () => {
  const { vaultSource, clock } = Route.useRouteContext();
  const navigate = useNavigate();
  const [state, setState] = useState<VaultState>({ _tag: "Starting" });
  // Bumped on each switch, so nothing shown for the last vault carries over.
  const [generation, setGeneration] = useState(0);
  const ready = state._tag === "Ready" ? state : undefined;
  const autosaves = ready?.autosaves;
  useSaveOnLeaving(autosaves);
  useCheckOnComingBack(ready?.comingBack);
  useRecentListed(ready?.listing, ready?.recentNotes);
  useListing(ready?.listing, ready?.comingBack);
  useLiveChanges(ready?.capabilities.watch, ready?.comingBack);

  useEffect(() => {
    let live = true;
    void vaultSource.start().then((start) => {
      if (live)
        setState(
          start._tag === "Ready" ? openVault(start.vault, clock, start.capabilities) : start,
        );
    });
    return () => {
      live = false;
    };
  }, [vaultSource, clock]);
  const server = vaultSource.server;

  /** Starts over: a Kushi server that could not be used is tried again. */
  const startAgain = async () => {
    const start = await vaultSource.start();
    setState(start._tag === "Ready" ? openVault(start.vault, clock, start.capabilities) : start);
  };

  /**
   * Switches to `vault`, once every change in the vault open now is written;
   * `beforeSwitch` runs between the two, e.g. to leave the last vault's note.
   * A change that cannot be written keeps the vault open now, with the
   * change and the notice that says it was not written.
   */
  const switchTo = async (
    vault: Vault,
    beforeSwitch?: () => Promise<void>,
    capabilities?: Capabilities,
  ) => {
    await autosaves?.flush();
    if (autosaves?.pending() === true) return;
    await beforeSwitch?.();
    setState(openVault(vault, clock, capabilities));
    setGeneration((count) => count + 1);
  };

  const open = async (beforeSwitch?: () => Promise<void>) => {
    const opened = await vaultSource.open();
    await match(opened, {
      Ok: async ({ value }) => {
        if (value._tag === "Opened") await switchTo(value.vault, beforeSwitch);
      },
      // The picker could not open; the screen stays as it was, to try again.
      Err: async () => undefined,
    });
  };

  /** 開啟其他目錄: the new vault opens at `/`, since its notes are not the last one's. */
  const openOther = () => open(() => navigate({ to: "/" }));

  const resume = async () => {
    const resumed = await vaultSource.resume();
    switch (resumed._tag) {
      case "Resumed":
        setState(openVault(resumed.vault, clock));
        return;
      // Refused: the screen stays as it was, to ask again.
      case "Denied":
        return;
      case "Gone":
        setState({ _tag: "NoVault" });
        return;
      default:
        unreachable(resumed);
    }
  };

  const connect = server === undefined ? undefined : <ServerConnect server={server} />;

  switch (state._tag) {
    case "Starting":
      return null;
    case "Unsupported":
      return <EmptyVault kind="unsupported" connect={connect} />;
    case "NoVault":
      return <EmptyVault kind="open" onOpen={() => void open()} connect={connect} />;
    case "NeedsPermission":
      return (
        <EmptyVault
          kind="resume"
          name={state.name}
          onResume={() => void resume()}
          onOpen={() => void open()}
          connect={connect}
        />
      );
    case "ChooseServerVault":
      return (
        <EmptyVault
          kind="other"
          content={
            server !== undefined && (
              <ChooseServerVault
                server={state.server}
                vaults={state.vaults}
                onChoose={(summary) => {
                  const { vault, capabilities } = server.choose(summary);
                  setState(openVault(vault, clock, capabilities));
                }}
                onCreate={async (name) => {
                  const created = await server.create(name);
                  if (created._tag === "Err") return false;
                  setState(openVault(created.value.vault, clock, created.value.capabilities));
                  return true;
                }}
              />
            )
          }
        />
      );
    case "ServerTrouble":
      return (
        <EmptyVault
          kind="other"
          content={
            <>
              <p>{troubleText(state.server, state.trouble)}</p>
              {state.trouble === "signedOut" ? (
                <button
                  type="button"
                  className="button"
                  onClick={() => void server?.signIn(state.server)}
                >
                  登入
                </button>
              ) : (
                <button type="button" className="button" onClick={() => void startAgain()}>
                  再試一次
                </button>
              )}
              <button type="button" className="empty-vault-other" onClick={() => void open()}>
                開啟目錄
              </button>
            </>
          }
        />
      );
    case "Ready":
      return (
        <SavingContext value={{ autosaves: state.autosaves, clock, openNotes: state.openNotes }}>
          <NoticesContext value={state.notices}>
            <VaultListingContext value={state.listing}>
              <ComingBackContext value={state.comingBack}>
                <RecentNotesContext value={state.recentNotes}>
                  <CapabilitiesContext value={state.capabilities}>
                    <VaultShell
                      key={generation}
                      vault={state.vault}
                      onOpenOther={() => void openOther()}
                      onSwitch={(adapter) =>
                        void switchTo(adapter.vault, undefined, adapter.capabilities)
                      }
                    />
                  </CapabilitiesContext>
                </RecentNotesContext>
              </ComingBackContext>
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
      <footer className="page-corner">
        <ThemeToggle />
        <VersionPanel
          commit={import.meta.env.VITE_COMMIT_SHORT}
          updater={updater}
          reset={() => resetApp(reloadPage)}
        />
      </footer>
    </>
  );
};

export const Route = createRootRouteWithContext<AppRouterContext>()({
  component: AppShell,
  notFoundComponent: NotFound,
});
