import { useId } from "react";
import type { NotePath } from "@kushi/core/core/vault/index.ts";
import { useModalDialog } from "../shell/dialog.tsx";
import { shownName } from "./moving.ts";

type DeleteDialogProps = {
  /** The file to delete. */
  readonly path: NotePath;
  /** What becomes of it (`Trash.explanation`). */
  readonly explanation: string;
  /** 刪除 was chosen; the dialog has closed. */
  readonly onDelete: () => void;
  /** Closed without deleting: 取消, Esc or a click outside. */
  readonly onCancel: () => void;
};

/**
 * 刪除「〈名稱〉」？: the confirmation (Dialog in docs/design-system.md)
 * before a file is deleted. It opens as it mounts, focus on 取消; unmount it
 * once it closes, by either way it ends.
 */
export const DeleteDialog = (props: DeleteDialogProps) => {
  const { dialog, end } = useModalDialog();
  const ids = useId();
  return (
    <dialog
      ref={dialog}
      className="dialog"
      aria-labelledby={`${ids}-title`}
      aria-describedby={`${ids}-text`}
      closedby="any"
      onClose={() => end(props.onCancel)}
    >
      <h1 id={`${ids}-title`} className="dialog-title">
        刪除「{shownName(props.path)}」？
      </h1>
      <p id={`${ids}-text`} className="dialog-text">
        {props.explanation}
      </p>
      <div className="dialog-actions">
        <button type="button" className="button" onClick={() => end(props.onCancel)}>
          取消
        </button>
        <button type="button" className="button button-danger" onClick={() => end(props.onDelete)}>
          刪除
        </button>
      </div>
    </dialog>
  );
};
