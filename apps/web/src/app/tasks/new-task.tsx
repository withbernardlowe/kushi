import { useRef, useState } from "react";
import type { Day } from "@kushi/core/core/tasks/index.ts";
import { PlusIcon } from "../icons.tsx";
import { usePhoneLayout } from "../shell/phone-layout.ts";
import { AddTaskSheet } from "./add-task-sheet.tsx";
import { TaskInput } from "./task-input.tsx";
import { useTasks, useTaskStore } from "./task-store.ts";
import { TasksOffNotice } from "./tasks-off-notice.tsx";

/** A task being typed, not added yet. */
export type TaskDraft = { readonly title: string; readonly day: Day | null };

const NOTHING: TaskDraft = { title: "", day: null };

/**
 * Adding tasks on the task page: a box at its top or, in the phone layout, ＋
 * at the bottom right and its Bottom Sheet. What is typed is kept here, above
 * both, so it stays as the window crosses 720px, and when the sheet is
 * closed; only leaving the page, or adding it, lets go of it.
 */
export const NewTask = (props: { readonly today: Day }) => {
  const store = useTaskStore();
  const { off } = useTasks();
  const phone = usePhoneLayout();
  const [draft, setDraft] = useState(NOTHING);
  const [sheetOpen, setSheetOpen] = useState(false);
  /** Whether the box takes over from a sheet that was open, and the focus with it. */
  const [takesOver, setTakesOver] = useState(false);
  const plus = useRef<HTMLButtonElement>(null);

  const [laidOutAsPhone, setLaidOutAsPhone] = useState(phone);
  if (phone !== laidOutAsPhone) {
    setLaidOutAsPhone(phone);
    setTakesOver(sheetOpen);
    // A title half typed stays in sight.
    setSheetOpen(phone && draft.title.trim() !== "");
  }

  const add = (): boolean => {
    if (!store.add(draft.title, draft.day)) return false;
    setDraft(NOTHING);
    return true;
  };
  const retry = () => void store.read();
  const notice = off !== undefined && <TasksOffNotice off={off} onRetry={retry} />;
  const typed = { today: props.today, draft, onDraft: setDraft, onAdd: add };

  if (!phone) return notice || <TaskInput {...typed} takesFocus={takesOver} />;
  return (
    <>
      {notice}
      <button
        ref={plus}
        type="button"
        className="add-button"
        aria-label="新增任務"
        aria-haspopup="dialog"
        onClick={() => setSheetOpen(true)}
      >
        <PlusIcon />
      </button>
      {sheetOpen && (
        <AddTaskSheet
          {...typed}
          off={off}
          onRetry={retry}
          opener={plus}
          onClose={() => setSheetOpen(false)}
        />
      )}
    </>
  );
};
