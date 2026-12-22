import { useId } from "react";
import { type NotePath, withoutNoteExtension } from "@kushi/core/core/vault/index.ts";
import { DialogWarning, useModalDialog } from "../shell/dialog.tsx";
import type { DeleteQuestion } from "./delete-question.ts";
import { useLinkCheck } from "./link-check.ts";

/** How many of the notes linking there are listed; the rest are counted. */
const LISTED_NOTES = 5;

type DeleteDialogProps = {
  /** What to delete. It is read as the dialog mounts. */
  readonly question: DeleteQuestion;
  /** What becomes of it (`Trash.explanation`). */
  readonly explanation: string;
  /** 刪除 was chosen; the dialog has closed. */
  readonly onDelete: () => void;
  /** Closed without deleting: 取消, Esc or a click outside. */
  readonly onCancel: () => void;
};

/**
 * The notes that link to what would be deleted, in a warning: each with its
 * folder, without `.md`.
 */
const LinkedFrom = (props: { readonly says: string; readonly notes: readonly NotePath[] }) => (
  <DialogWarning>
    {props.says}
    <ul className="delete-dialog-notes">
      {props.notes.slice(0, LISTED_NOTES).map((path) => (
        <li key={path}>{withoutNoteExtension(path)}</li>
      ))}
      {props.notes.length > LISTED_NOTES && (
        <li>{`還有 ${props.notes.length - LISTED_NOTES} 篇`}</li>
      )}
    </ul>
  </DialogWarning>
);

/** What the link check found: a warning, how many notes it could not read, or, with neither, that no note links there. */
const CheckResult = (props: {
  readonly question: DeleteQuestion;
  readonly notes: readonly NotePath[];
  readonly unread: number;
}) => {
  const { question, notes, unread } = props;
  return (
    <>
      {notes.length > 0 && <LinkedFrom says={question.linkedFrom(notes.length)} notes={notes} />}
      {unread > 0 && (
        <p className="delete-dialog-unread">{`有 ${unread} 篇筆記讀不到，沒有檢查。`}</p>
      )}
      {notes.length === 0 && unread === 0 && (
        <span className="visually-hidden">{question.notLinked}</span>
      )}
    </>
  );
};

/**
 * 刪除「〈名稱〉」？: the confirmation (Dialog in docs/design-system.md)
 * before anything is deleted. It opens as it mounts, focus on 取消, and
 * checks which notes link to it; 刪除 waits for that. Unmount it once it
 * closes, by either way it ends.
 */
export const DeleteDialog = (props: DeleteDialogProps) => {
  const { dialog, end } = useModalDialog();
  const ids = useId();
  const check = useLinkCheck(props.question.targets);
  const checking = check._tag === "Checking";
  return (
    <dialog
      ref={dialog}
      className="dialog"
      aria-labelledby={`${ids}-title`}
      // A live region tells only what changes: the check under way is read with the dialog.
      aria-describedby={checking ? `${ids}-text ${ids}-links` : `${ids}-text`}
      closedby="any"
      onClose={() => end(props.onCancel)}
    >
      <h1 id={`${ids}-title`} className="dialog-title">
        {props.question.title}
      </h1>
      <p id={`${ids}-text`} className="dialog-text">
        {props.explanation}
      </p>
      <div role="status" id={`${ids}-links`} className="delete-dialog-links">
        {checking ? (
          <p className="delete-dialog-checking">正在檢查連結…</p>
        ) : (
          <CheckResult question={props.question} notes={check.notes} unread={check.unread} />
        )}
      </div>
      <div className="dialog-actions">
        <button type="button" className="button" onClick={() => end(props.onCancel)}>
          取消
        </button>
        <button
          type="button"
          className="button button-danger"
          disabled={checking}
          onClick={() => end(props.onDelete)}
        >
          刪除
        </button>
      </div>
    </dialog>
  );
};
