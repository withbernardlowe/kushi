import { type ReactNode, type ToggleEvent, useId, useState } from "react";
import { unreachable } from "@kushi/core/lib/result/index.ts";
import { OFFLINE_RENAME, type RemoteView } from "../vault/remote-status.ts";
import {
  agoLabel,
  serverLabel,
  type SyncState,
  syncLabel,
  syncStateOf,
  syncTone,
} from "./sync-state.ts";

/**
 * The top bar's sync status (SyncStatus in docs/design-system.md): a dot
 * and a word left of ⋯, for a vault on a server. Quiet states fade with the
 * top bar; `warn` ones stay while immersed. Clicked, it opens the details.
 */
export const SyncStatus = (props: { readonly vaultName: string; readonly remote: RemoteView }) => {
  const state = syncStateOf(props.remote);
  const tone = syncTone(state);
  const detailsId = useId();
  const [open, setOpen] = useState(false);
  // Read when the details open, so 上次同步 is current each time.
  const [openedAt, setOpenedAt] = useState(() => new Date());

  const onToggle = (event: ToggleEvent<HTMLDivElement>) => {
    const opened = event.newState === "open";
    if (opened) setOpenedAt(new Date());
    setOpen(opened);
  };

  return (
    <>
      <button
        type="button"
        className="sync-status"
        data-state={state._tag}
        data-tone={tone}
        aria-expanded={open}
        commandfor={detailsId}
        command="toggle-popover"
      >
        <span className="sync-status-dot" aria-hidden="true" />
        {syncLabel(state)}
      </button>
      <div
        id={detailsId}
        className="sync-details"
        popover="auto"
        role="dialog"
        aria-label="同步狀態"
        onToggle={onToggle}
      >
        {open && (
          <SyncDetails
            state={state}
            vaultName={props.vaultName}
            remote={props.remote}
            now={openedAt}
          />
        )}
      </div>
    </>
  );
};

/** What the details say in `state`: a heading, the facts, and a note on what it means. */
const SyncDetails = (props: {
  readonly state: SyncState;
  readonly vaultName: string;
  readonly remote: RemoteView;
  readonly now: Date;
}) => {
  const { state, remote } = props;
  const facts: (readonly [string, string])[] = [];
  if (remote.lastSynced !== undefined) {
    facts.push(["上次同步", agoLabel(remote.lastSynced, props.now)]);
  }
  if (remote.server !== undefined) facts.push(["伺服器", serverLabel(remote.server)]);
  return (
    <>
      <p className="sync-details-heading">{headingOf(state, props.vaultName)}</p>
      {noteOf(state)}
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
    </>
  );
};

const headingOf = (state: SyncState, vaultName: string): string => {
  switch (state._tag) {
    case "Synced":
      return `「${vaultName}」已同步`;
    case "Syncing":
      return `「${vaultName}」同步中`;
    case "Offline":
      return "離線中";
    default:
      return unreachable(state);
  }
};

const noteOf = (state: SyncState): ReactNode => {
  switch (state._tag) {
    case "Synced":
    case "Syncing":
      return null;
    case "Offline":
      return (
        <p className="sync-details-note">
          {state.pending === 0
            ? "恢復連線後自動同步。"
            : `${state.pending} 筆修改還沒送出，恢復連線後自動送出。`}
          {`${OFFLINE_RENAME}。`}
        </p>
      );
    default:
      return unreachable(state);
  }
};
