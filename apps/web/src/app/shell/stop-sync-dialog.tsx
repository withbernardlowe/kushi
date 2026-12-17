import { useEffect, useId, useRef } from "react";

type StopSyncDialogProps = {
  /** The folder on this computer the vault syncs to, by name. */
  readonly folder: string;
  /** The vault on the server, by name. */
  readonly vaultName: string;
  /** What this device keeps once it stops, as 離線存取 names it. */
  readonly next: string;
  /** How many notes have changes not sent yet while offline; 0 when online or none wait. */
  readonly unsent: number;
  /** The person chose to stop. */
  readonly onStop: () => void;
  /** Closed, stopped or not: 取消, Esc, a click outside, or after onStop. */
  readonly onClose: () => void;
};

/**
 * 停止同步電腦上的「〈目錄〉」目錄？: the confirmation (Dialog in
 * docs/design-system.md) before a vault stops syncing to a folder on this
 * computer, as 離線存取 changes from it to another choice. Offline with
 * changes not sent, a warning says they stay only in the folder. It opens as
 * it mounts; unmount it once it closes.
 */
export const StopSyncDialog = (props: StopSyncDialogProps) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const ids = useId();

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="dialog"
      aria-labelledby={`${ids}-title`}
      closedby="any"
      onClose={props.onClose}
    >
      <form method="dialog" onSubmit={props.onStop}>
        <h1 id={`${ids}-title`} className="dialog-title">
          停止同步電腦上的「{props.folder}」目錄？
        </h1>
        {props.unsent > 0 && (
          <p className="dialog-warning">
            <WarnIcon />
            <span>
              {`離線中，有 ${props.unsent} 篇筆記的修改還沒送到伺服器。現在停止，這些修改只留在電腦上的目錄裡。`}
            </span>
          </p>
        )}
        <p className="dialog-text">
          {`目錄裡的檔案留在這台電腦上，不再跟伺服器連動。伺服器上的「${props.vaultName}」不受影響，這台裝置之後改成「${props.next}」。`}
        </p>
        <div className="dialog-actions">
          <button type="button" className="button" onClick={() => dialog.current?.close()}>
            取消
          </button>
          <button type="submit" className="button button-primary">
            {props.unsent > 0 ? "仍然停止同步" : "停止同步"}
          </button>
        </div>
      </form>
    </dialog>
  );
};

/** ⚠: a triangle with a mark, 16px, 1.5 stroke with round caps, the warn colour. */
const WarnIcon = () => (
  <svg
    className="dialog-warning-icon"
    viewBox="0 0 16 16"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M8 2.25 14.25 13.5H1.75z" />
    <path d="M8 6.5v3M8 11.6v.05" />
  </svg>
);
