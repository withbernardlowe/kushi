import { useEffect, useId, useRef, useState } from "react";
import { type NotePath, parseNotePath, type VaultEntry } from "@kushi/core/core/vault/index.ts";
import { type PendingImport, previewImport, shownFolder, summaryOf } from "./importing.ts";

/** A size in bytes as people read it: `6 B`, `12 KB`, `1.5 MB`. */
const sizeText = (bytes: number): string => {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const shown = unit === 0 || value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${shown.toLocaleString("zh-TW")} ${units[unit] ?? ""}`;
};

const counted = (count: number): string => count.toLocaleString("zh-TW");

/** Every folder of the vault, at every level, in the order the tree shows them. */
const foldersIn = (entries: readonly VaultEntry[]): NotePath[] =>
  entries.flatMap((entry) =>
    entry.kind === "folder" ? [entry.path, ...foldersIn(entry.children)] : [],
  );

/** How the title names what was dropped: `「aaa」`, or `「aaa」等 3 項`. */
const sourceText = (pending: PendingImport): string => {
  const [first] = pending.dropped.source;
  const count = pending.dropped.source.length;
  return count === 1
    ? `「${first?.name ?? ""}」`
    : `「${first?.name ?? ""}」等 ${counted(count)} 項`;
};

/** What stays on the computer, in the sentence about the one-time copy. */
const leftBehindText = (pending: PendingImport): string => {
  const [first] = pending.dropped.source;
  if (pending.dropped.source.length > 1 || first === undefined) return "這些檔案和目錄";
  return first.kind === "folder" ? `「${first.name}」目錄` : `「${first.name}」`;
};

/** The sentence saying an import is a one-time copy (#184: 匯入 is never 同步). */
const oneTimeCopyText = (pending: PendingImport, vaultName: string): string =>
  `這是一次性的複製。匯入之後，電腦上的${leftBehindText(pending)}不會再跟「${vaultName}」連動，` +
  `在那裡的修改不會進到「${vaultName}」。`;

type ImportDialogProps = {
  /** The drop waiting for its confirmation; undefined while the dialog is closed. */
  readonly pending: PendingImport | undefined;
  /** The folder it was dropped on; undefined for the root. */
  readonly target: NotePath | undefined;
  readonly vaultName: string;
  /** The vault as last listed. */
  readonly entries: readonly VaultEntry[];
  /** 匯入, into the folder chosen. */
  readonly onImport: (target: NotePath | undefined) => void;
  /** Closed without importing: 取消, Esc or a click outside. */
  readonly onClose: () => void;
};

/**
 * The confirmation before an import (Dialog in docs/design-system.md): where
 * it goes, which can be changed, how many notes and other files and their
 * size, what is left out and by which rules, and that it is a one-time copy.
 */
export const ImportDialog = (props: ImportDialogProps) => {
  const { pending } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const ids = useId();
  const [target, setTarget] = useState(props.target);
  const [changing, setChanging] = useState(false);
  const [at] = useState(() => new Date());
  // Ending once: importing closes the dialog, which fires `close` too.
  const ended = useRef(false);

  useEffect(() => {
    const element = dialog.current;
    if (pending === undefined || element === null) return;
    ended.current = false;
    setTarget(props.target);
    setChanging(false);
    element.showModal();
  }, [pending, props.target]);

  const end = (importing: boolean) => {
    if (ended.current) return;
    ended.current = true;
    dialog.current?.close();
    if (importing) props.onImport(target);
    else props.onClose();
  };

  const summary =
    pending === undefined
      ? undefined
      : summaryOf(previewImport(pending, target, props.entries, at));
  const where = (folder: NotePath | undefined) =>
    folder === undefined ? props.vaultName : `${props.vaultName} / ${shownFolder("", folder)}`;

  return (
    <dialog
      ref={dialog}
      className="dialog import-dialog"
      aria-labelledby={`${ids}-title`}
      closedby="any"
      onClose={() => end(false)}
    >
      {pending !== undefined && summary !== undefined && (
        <>
          <h1 id={`${ids}-title`} className="dialog-title">
            把{sourceText(pending)}匯入「{props.vaultName}」？
          </h1>
          <dl className="import-dialog-facts">
            <div>
              <dt id={`${ids}-where`}>放到</dt>
              <dd>
                {changing ? (
                  <select
                    className="import-dialog-folder"
                    aria-labelledby={`${ids}-where`}
                    value={target ?? ""}
                    onChange={(event) => {
                      const chosen = parseNotePath(event.currentTarget.value);
                      setTarget(chosen._tag === "Ok" ? chosen.value : undefined);
                    }}
                  >
                    <option value="">{where(undefined)}</option>
                    {foldersIn(props.entries).map((folder) => (
                      <option key={folder} value={folder}>
                        {where(folder)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <>
                    <span>{where(target)}</span>
                    <button
                      type="button"
                      className="import-dialog-change"
                      onClick={() => setChanging(true)}
                    >
                      更改
                    </button>
                  </>
                )}
              </dd>
            </div>
            <div>
              <dt>筆記</dt>
              <dd>{counted(summary.notes)} 篇</dd>
            </div>
            <div>
              <dt>其他檔案</dt>
              <dd>{counted(summary.others)} 個</dd>
            </div>
            <div>
              <dt>總大小</dt>
              <dd>{sizeText(summary.bytes)}</dd>
            </div>
            {summary.leftOut > 0 && (
              <div>
                <dt>不匯入</dt>
                <dd>{counted(summary.leftOut)} 個</dd>
              </div>
            )}
          </dl>
          {summary.leftOut > 0 && (
            <p className="import-dialog-left-out">{summary.leftOutNames.join("　")}</p>
          )}
          <p className="dialog-text">{oneTimeCopyText(pending, props.vaultName)}</p>
          <div className="dialog-actions">
            <button type="button" className="button" onClick={() => end(false)}>
              取消
            </button>
            <button type="button" className="button button-primary" onClick={() => end(true)}>
              匯入
            </button>
          </div>
        </>
      )}
    </dialog>
  );
};
