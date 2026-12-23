import { flushSync } from "react-dom";
import type { Task } from "@kushi/core/core/tasks/index.ts";
import type { Notices } from "../notice/notices.ts";
import { taskCheckId } from "./task-check.tsx";
import { boxBeside, focusOnTasks } from "./task-focus.ts";
import type { TaskStore } from "./task-store.ts";

/**
 * Deletes a task, asking nothing: a notice says so and offers 復原. Each
 * deletion has a notice of its own, which needs the task page no more: 復原
 * works from any page, and after other deletions.
 */
export const deleteTask = (store: TaskStore, notices: Notices, { id, title }: Task): void => {
  const key = `task-deleted-${id}`;

  const undo = () => {
    const restored = flushSync(() => {
      if (!store.change(id, { deleted: false })) return false;
      notices.dismiss(key);
      return true;
    });
    if (restored) {
      focusOnTasks(document.getElementById(taskCheckId(id)));
      return;
    }
    notices.show({
      key,
      tone: "warn",
      text: `「${title}」沒有復原，任務現在不能修改。`,
      actions: [
        { label: "再試一次", run: undo },
        { label: "關閉", run: () => notices.dismiss(key) },
      ],
    });
  };

  // The row goes, and the focus in it.
  const next = boxBeside(id);
  if (!flushSync(() => store.change(id, { deleted: true }))) return;
  focusOnTasks(next);
  notices.show({
    key,
    tone: "info",
    text: `已刪除「${title}」`,
    actions: [{ label: "復原", run: undo }],
  });
};
