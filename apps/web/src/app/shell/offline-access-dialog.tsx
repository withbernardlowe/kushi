import { useEffect, useId, useRef, useState } from "react";
import type { OfflineAccess } from "../../adapters/remote-vault.ts";

/** One choice of 離線存取: what it keeps, in the person's words, and the button that applies it. */
type Choice = {
  readonly access: OfflineAccess;
  readonly label: string;
  readonly description: string;
  /** A line under the description, on where it works. */
  readonly note?: string;
  /** The button that applies it, in place of 套用 (選擇目錄… for a folder on this computer). */
  readonly action: string;
};

/**
 * The choices, in order. One a browser cannot offer (同步到電腦上的目錄
 * without `showDirectoryPicker`) is left out of this list where it is made.
 */
const CHOICES: readonly Choice[] = [
  {
    access: "opened",
    label: "只存打開過的筆記",
    description: "最省空間。離線時只能打開看過的筆記。",
    action: "套用",
  },
  {
    access: "browser",
    label: "在這個瀏覽器存下全部筆記",
    description: "離線時每篇筆記都能打開，附件用到才下載。手機也能用。",
    action: "套用",
  },
];

/** 同步到電腦上的目錄, offered only where the browser can pick a folder. */
const SYNC_TO_FOLDER: Choice = {
  access: "folder",
  label: "同步到電腦上的目錄",
  description: "筆記和附件都存成電腦上的檔案，Obsidian、git 也能打開。Kushi 開著時同步。",
  note: "只有電腦上的 Chrome、Edge 能用。",
  action: "選擇目錄…",
};

/** The name of `access`, as the dialog lists it. */
export const offlineAccessLabel = (access: OfflineAccess): string =>
  [...CHOICES, SYNC_TO_FOLDER].find((each) => each.access === access)?.label ?? access;

type OfflineAccessDialogProps = {
  /** The vault's name, as the title says it. */
  readonly vaultName: string;
  /** How much this device keeps now, chosen when the dialog opens. */
  readonly current: OfflineAccess;
  /**
   * Whether this browser can sync to a folder on the computer, offering the
   * third choice; it is offered anyway while it is the current one.
   */
  readonly canSyncToFolder?: boolean;
  /** The person chose `access` and applied it. */
  readonly onApply: (access: OfflineAccess) => void;
  /** Closed, applied or not: 取消, Esc, a click outside, or after onApply. */
  readonly onClose: () => void;
};

/**
 * 離線存取…: a modal dialog (Dialog in docs/design-system.md) asking how much
 * of the open vault this device keeps, one radio choice each with what it
 * means. The button applies the choice; 取消, Esc or a click outside leave it
 * as it was. It opens as it mounts; unmount it once it closes.
 */
export const OfflineAccessDialog = (props: OfflineAccessDialogProps) => {
  const { current } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const ids = useId();
  const [chosen, setChosen] = useState<OfflineAccess>(current);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const choices =
    props.canSyncToFolder === true || current === "folder" ? [...CHOICES, SYNC_TO_FOLDER] : CHOICES;
  // The current choice takes nothing more: its button only closes, as 套用.
  const action =
    chosen === current ? "套用" : choices.find((each) => each.access === chosen)?.action;

  return (
    <dialog
      ref={dialog}
      className="dialog offline-access-dialog"
      aria-labelledby={`${ids}-title`}
      closedby="any"
      onClose={props.onClose}
    >
      <form
        method="dialog"
        onSubmit={() => {
          if (chosen !== current) props.onApply(chosen);
        }}
      >
        <h1 id={`${ids}-title`} className="dialog-title">
          在這台裝置上，「{props.vaultName}」要存多少？
        </h1>
        <fieldset className="offline-access-choices">
          {choices.map((each) => (
            <label key={each.access} className="offline-access-choice">
              <input
                type="radio"
                name={`${ids}-access`}
                value={each.access}
                checked={each.access === chosen}
                aria-describedby={`${ids}-${each.access}`}
                onChange={() => setChosen(each.access)}
              />
              <span className="offline-access-text">
                <span className="offline-access-label">{each.label}</span>
                <span id={`${ids}-${each.access}`} className="offline-access-description">
                  {each.description}
                </span>
                {each.note !== undefined && (
                  <span className="offline-access-note">{each.note}</span>
                )}
              </span>
            </label>
          ))}
        </fieldset>
        <div className="dialog-actions">
          <button type="button" className="button" onClick={() => dialog.current?.close()}>
            取消
          </button>
          <button type="submit" className="button">
            {action}
          </button>
        </div>
      </form>
    </dialog>
  );
};
