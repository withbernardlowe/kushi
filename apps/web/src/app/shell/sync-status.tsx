import { Link } from "@tanstack/react-router";
import {
  type ReactNode,
  type ToggleEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { unreachable } from "@kushi/core/lib/result/index.ts";
import type { UnsyncedFile } from "@kushi/core/sync/index.ts";
import type { ReadActivity } from "@kushi/core/sync/protocol.ts";
import { latestSummary } from "../activity/activity-view.ts";
import { useImportProgress } from "../vault/import-progress.ts";
import { OFFLINE_RENAME, type RemoteView } from "../vault/remote-status.ts";
import { BottomSheet } from "./bottom-sheet.tsx";
import {
  agoLabel,
  reasonLabel,
  serverLabel,
  type SyncState,
  syncLabel,
  syncStateOf,
  syncTone,
} from "./sync-state.ts";
import { useSheetButton } from "./use-sheet-button.ts";

/**
 * The top bar's sync status (SyncStatus in docs/design-system.md): a dot
 * and a word left of ⋯, for a vault on a server. A vault on this computer
 * (no `remote`) shows it only while an import runs. Quiet states fade with
 * the top bar; `warn` ones stay while immersed. Clicked, it opens the details,
 * in the phone layout as a Bottom Sheet.
 */
export const SyncStatus = (props: {
  readonly vaultName: string;
  /** The server the vault syncs with; undefined for a vault on this computer. */
  readonly remote: RemoteView | undefined;
  /** 繼續使用「〈目錄〉」: asks the browser for the folder on the computer again. */
  readonly onAllowFolder?: () => void;
  /** Opens the file at `path`, a file that did not sync. */
  readonly onOpenFile?: (path: string) => void;
  /** The vault's activity log, which the details link to; absent where there is none. */
  readonly activity?: ActivityOf;
  /**
   * How a state with nothing wrong shows in the phone layout: only its dot,
   * the words for a screen reader (`dot`), or not at all (`hidden`). With
   * its words when left out, as anything wrong always is.
   */
  readonly quiet?: "dot" | "hidden";
}) => {
  const importing = useImportProgress();
  const detailsId = useId();
  const details = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  // Taken away while open, as when the window narrows to the phone layout, it tells of no toggle.
  const detailsRef = useCallback((element: HTMLDivElement | null) => {
    details.current = element;
    if (element === null) setOpen(false);
  }, []);
  const { inSheet, sheetOpen, button, sheetButtonProps, sheetProps } = useSheetButton();
  // Read when the details open, so 上次同步 is current each time.
  const [openedAt, setOpenedAt] = useState(() => new Date());

  const onToggle = (event: ToggleEvent<HTMLDivElement>) => {
    const opened = event.newState === "open";
    if (opened) setOpenedAt(new Date());
    setOpen(opened);
  };

  const state: SyncState | undefined =
    props.remote !== undefined
      ? syncStateOf(props.remote, importing)
      : importing === undefined
        ? undefined
        : { _tag: "Importing", ...importing };
  if (state === undefined) return null;
  const tone = syncTone(state);
  const quiet = tone === "quiet" ? props.quiet : undefined;
  // Well again while its details are open: they stay until closed.
  if (quiet === "hidden" && !open && !sheetOpen) return null;
  const shown = {
    state,
    vaultName: props.vaultName,
    remote: props.remote,
    now: openedAt,
    onOpenFile: props.onOpenFile,
    ...(props.onAllowFolder === undefined ? {} : { onAllowFolder: props.onAllowFolder }),
    ...(props.activity === undefined ? {} : { activity: props.activity }),
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className="sync-status"
        data-state={state._tag}
        data-tone={tone}
        {...(inSheet
          ? {
              ...sheetButtonProps,
              onClick: () => {
                setOpenedAt(new Date());
                sheetButtonProps.onClick();
              },
            }
          : { "aria-expanded": open, commandfor: detailsId, command: "toggle-popover" })}
      >
        {state._tag === "Importing" || (state._tag === "Downloading" && state.up === true) ? (
          <ImportIcon />
        ) : state._tag === "Downloading" ? (
          <DownloadIcon />
        ) : (
          <span className="sync-status-dot" aria-hidden="true" />
        )}
        <span className={quiet === "dot" ? "visually-hidden" : undefined}>{syncLabel(state)}</span>
      </button>
      {inSheet ? (
        sheetOpen && (
          <BottomSheet {...sheetProps} label="同步狀態">
            {(close) => (
              <div className="sync-details-sheet">
                <DetailsOf {...shown} onClose={close} />
              </div>
            )}
          </BottomSheet>
        )
      ) : (
        <div
          id={detailsId}
          ref={detailsRef}
          className="sync-details"
          popover="auto"
          role="dialog"
          aria-label="同步狀態"
          onToggle={onToggle}
        >
          {open && <DetailsOf {...shown} onClose={() => details.current?.hidePopover()} />}
        </div>
      )}
    </>
  );
};

/** A vault's activity log (活動紀錄), as the details link to it. */
export type ActivityOf = {
  /** Reads a page of the log from the server. */
  readonly read: ReadActivity;
  /** The time now, which tells whether the latest entry was today. */
  readonly now: () => Date;
};

/** What the details say, in the popover and in the Bottom Sheet; `onClose` closes either. */
const DetailsOf = ({
  state,
  remote,
  onOpenFile,
  ...props
}: {
  readonly state: SyncState;
  readonly vaultName: string;
  readonly remote: RemoteView | undefined;
  readonly now: Date;
  readonly activity?: ActivityOf;
  readonly onAllowFolder?: () => void;
  readonly onOpenFile: ((path: string) => void) | undefined;
  readonly onClose: () => void;
}) => {
  if (state._tag === "Importing") return <ImportDetails state={state} />;
  if (remote === undefined) return null;
  return (
    <SyncDetails
      {...props}
      state={state}
      remote={remote}
      onOpenFile={(path) => {
        props.onClose();
        onOpenFile?.(path);
      }}
    />
  );
};

/** What the details say in `state`: a heading, the facts, and a note on what it means. */
const SyncDetails = (props: {
  readonly state: SyncState;
  readonly vaultName: string;
  readonly remote: RemoteView;
  readonly now: Date;
  readonly activity?: ActivityOf;
  readonly onAllowFolder?: () => void;
  readonly onOpenFile: (path: string) => void;
  /** Closes the details. */
  readonly onClose: () => void;
}) => {
  const { state, remote } = props;
  const facts: (readonly [string, string])[] = [];
  if (remote.lastSynced !== undefined) {
    facts.push(["上次同步", agoLabel(remote.lastSynced, props.now)]);
  }
  if (remote.localFolder !== undefined) facts.push(["電腦上的目錄", `「${remote.localFolder}」`]);
  if (remote.server !== undefined) facts.push(["伺服器", serverLabel(remote.server)]);
  return (
    <>
      <p className="sync-details-heading">
        {headingOf(state, props.vaultName, remote.localFolder)}
      </p>
      {state._tag === "Downloading" && <ProgressOf progress={state} />}
      {(state._tag === "Syncing" || state._tag === "Unsynced" || state._tag === "SyncFailed") &&
        state.transfer !== undefined && <ProgressOf progress={state.transfer} done="已傳 " />}
      {(state._tag === "Unsynced" || state._tag === "SyncFailed") && (
        <UnsyncedFiles
          files={state.files}
          now={props.now}
          retryAt={state._tag === "SyncFailed" ? state.retryAt : undefined}
          onOpen={props.onOpenFile}
        />
      )}
      {noteOf(state, remote.localFolder)}
      {state._tag === "SyncFailed" && remote.retryNow !== undefined && (
        <p>
          <button type="button" className="button" onClick={remote.retryNow}>
            現在再試
          </button>
        </p>
      )}
      {state._tag === "NeedsPermission" && (
        <p>
          <button type="button" className="button" onClick={props.onAllowFolder}>
            繼續使用「{remote.localFolder ?? props.vaultName}」
          </button>
        </p>
      )}
      {facts.length > 0 && (
        <dl className="sync-details-facts">
          {facts.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {remote.localFolder !== undefined &&
        state._tag !== "Downloading" &&
        state._tag !== "NeedsPermission" && (
          <p className="sync-details-aside">
            Kushi 關著時不同步，要一直同步，用 kushi sync --watch。
          </p>
        )}
      {props.activity !== undefined && (
        <ActivityLink activity={props.activity} onOpen={props.onClose} />
      )}
    </>
  );
};

/**
 * 活動紀錄, a link to the activity log, and after it the latest entry
 * summed up, read when the details open; nothing after it while it is
 * read, when the log is empty, or when it cannot be read.
 */
const ActivityLink = (props: { readonly activity: ActivityOf; readonly onOpen: () => void }) => {
  const { read, now } = props.activity;
  const [summary, setSummary] = useState<string>();
  useEffect(() => {
    let current = true;
    void read({ limit: 1 }).then((page) => {
      const latest = page._tag === "Ok" ? page.value.entries[0] : undefined;
      if (current && latest !== undefined) setSummary(latestSummary(latest, now()));
    });
    return () => {
      current = false;
    };
  }, [read, now]);
  return (
    <p className="sync-details-activity">
      <Link to="/activity" className="sync-details-link" onClick={props.onOpen}>
        活動紀錄
      </Link>
      {summary !== undefined && <span className="sync-details-summary">{summary}</span>}
    </p>
  );
};

/** How many files the details list at most; the rest are counted. */
const MAX_LISTED = 5;

/** The files that did not sync, one a row: the name, which opens it, and why. */
const UnsyncedFiles = (props: {
  readonly files: readonly UnsyncedFile[];
  readonly now: Date;
  readonly retryAt: Date | undefined;
  readonly onOpen: (path: string) => void;
}) => {
  const rest = props.files.length - MAX_LISTED;
  return (
    <>
      <ul className="sync-details-files">
        {props.files.slice(0, MAX_LISTED).map((file) => (
          <li key={file.path}>
            <button
              type="button"
              className="sync-details-file"
              onClick={() => props.onOpen(file.path)}
            >
              {file.path}
            </button>
            <span className="sync-details-reason">
              {reasonLabel(file.reason, { at: props.retryAt, now: props.now })}
            </span>
          </li>
        ))}
      </ul>
      {rest > 0 && <p className="sync-details-note">還有 {rest} 個</p>}
    </>
  );
};

/** ↓ into the folder on the computer: an arrow down, 14px, 1.5 stroke with round caps. */
const DownloadIcon = () => (
  <svg
    className="sync-status-icon"
    viewBox="0 0 16 16"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
  >
    <path
      d="M8 4v8M4.5 8.5 8 12l3.5-3.5"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/** ↑ into the vault: an arrow up, 14px, 1.5 stroke with round caps. */
const ImportIcon = () => (
  <svg
    className="sync-status-icon"
    viewBox="0 0 16 16"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
  >
    <path
      d="M8 12V4M4.5 7.5 8 4l3.5 3.5"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const counted = (count: number): string => count.toLocaleString("zh-TW");

/** A progress bar, and below it how many of the files are done, after `done`. */
const ProgressOf = (props: {
  readonly progress: { readonly done: number; readonly total: number };
  readonly done?: string;
}) => (
  <>
    <progress
      className="sync-details-progress"
      value={props.progress.done}
      max={props.progress.total}
    />
    <p className="sync-details-count">
      {props.done}
      {counted(props.progress.done)} / {counted(props.progress.total)} 個檔案
    </p>
  </>
);

/** An import's details: what is imported, a progress bar, the files done, and how to go on after closing. */
const ImportDetails = (props: { readonly state: Extract<SyncState, { _tag: "Importing" }> }) => {
  const { state } = props;
  return (
    <>
      <p className="sync-details-heading">{headingOf(state, "")}</p>
      <ProgressOf progress={state} />
      {noteOf(state)}
    </>
  );
};

const headingOf = (state: SyncState, vaultName: string, folder?: string): string => {
  switch (state._tag) {
    case "Synced":
      return `「${vaultName}」已同步`;
    case "Syncing":
      return `「${vaultName}」同步中`;
    case "Downloading":
      return state.up === true
        ? `正在把電腦上的「${folder ?? vaultName}」目錄上傳到「${vaultName}」`
        : `正在把「${vaultName}」下載到電腦上的「${folder ?? vaultName}」目錄`;
    case "Importing":
      return `正在匯入${state.source}`;
    case "Offline":
      return "離線中";
    case "NeedsPermission":
      return "同步暫停：需要許可";
    case "Unsynced":
      return `「${vaultName}」已同步，${state.files.length} 個檔案沒同步`;
    case "SyncFailed":
      return `${state.failed} 個檔案同步失敗`;
    default:
      return unreachable(state);
  }
};

/** What the details add below the facts; `localFolder` is the folder on this computer it syncs to. */
const noteOf = (state: SyncState, localFolder?: string): ReactNode => {
  switch (state._tag) {
    case "Synced":
    case "Syncing":
      return null;
    case "Downloading":
      return state.up === true ? (
        <p className="sync-details-aside">關掉 Kushi 時暫停，下次打開接著上傳。</p>
      ) : (
        <p className="sync-details-aside">
          下載完之前，還沒下載的筆記照樣從伺服器打開。關掉 Kushi 時暫停，下次打開接著下載。
        </p>
      );
    case "Importing":
      return (
        <p className="sync-details-note">
          已經匯入的筆記馬上出現在目錄樹裡。關掉 Kushi
          時暫停，下次打開，再拖一次同一個目錄就接著匯入。
        </p>
      );
    case "Offline":
      return (
        <p className="sync-details-note">
          {state.pending === 0
            ? "恢復連線後自動同步。"
            : `${state.pending} 筆修改還沒送出，恢復連線後自動送出。`}
          {`${OFFLINE_RENAME}。`}
        </p>
      );
    case "NeedsPermission":
      return (
        <p className="sync-details-note">
          要繼續同步「{localFolder}」，需要瀏覽器的許可。在許可之前，修改會先存在 Kushi 裡。
        </p>
      );
    case "Unsynced":
    case "SyncFailed":
      return (
        <>
          {state.files.some((file) => file.reason._tag === "TooLarge") && (
            <p className="sync-details-note">
              這些檔案留在電腦上的「{localFolder}」目錄裡，不會送到伺服器，別的裝置看不到。
            </p>
          )}
          {state._tag === "SyncFailed" && <p className="sync-details-note">其他檔案照常同步。</p>}
        </>
      );
    default:
      return unreachable(state);
  }
};
