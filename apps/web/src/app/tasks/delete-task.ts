import { flushSync } from "react-dom";
import type { Task } from "@kushi/core/core/tasks/index.ts";
import type { Notices } from "../notice/notices.ts";
import { focusOnPage } from "../shell/page-focus.ts";
import { taskCheckId } from "./task-check.tsx";
import type { TaskStore } from "./task-store.ts";

/**
 * Puts the focus on `target`, or on the page's heading without one, when what
 * had it is gone. By keyboard it is brought into view too; someone using the
 * mouse stays where they were looking.
 */
const focusOnTasks = (target: Element | null | undefined) => {
  const { activeElement: before } = document;
  const heading = document.querySelector(".task-page h1");
  const element = target ?? heading;
  if (!(element instanceof HTMLElement)) return;
  focusOnPage(element);
  if (document.activeElement !== before && element.matches(":focus-visible")) {
    element.scrollIntoView({ block: "nearest" });
  }
};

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

  // The next task's box, or the one before: the row goes, and the focus in it.
  const boxes = Array.from(document.querySelectorAll(".task-check"));
  const at = boxes.findIndex((box) => box.id === taskCheckId(id));
  const next = boxes[at + 1] ?? boxes[at - 1];
  if (!flushSync(() => store.change(id, { deleted: true }))) return;
  focusOnTasks(next);
  notices.show({
    key,
    tone: "info",
    text: `已刪除「${title}」`,
    actions: [{ label: "復原", run: undo }],
  });
};
