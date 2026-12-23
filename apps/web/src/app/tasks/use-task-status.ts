import { useLayoutEffect, useRef, useState } from "react";
import { focusOnPage } from "../shell/page-focus.ts";
import { taskCheckId } from "./task-check.tsx";
import type { SetStatus } from "./task-row.tsx";
import type { TaskStore } from "./task-store.ts";

/**
 * Finishing and reopening tasks on the task page. A task finished here stays
 * where it is until the page is left, so that a wrong click is easily taken
 * back: `inPlace` has the IDs of those (see `groupTasks`). It is the page's
 * own, kept nowhere, so reading the file again changes nothing of it.
 */
export const useTaskStatus = (
  store: TaskStore,
): { readonly inPlace: ReadonlySet<string>; readonly setStatus: SetStatus } => {
  const [inPlace, setInPlace] = useState<ReadonlySet<string>>(new Set());
  const changed = useRef<{ readonly id: string; readonly byKey: boolean }>(undefined);

  // A task put back in its group from 已完成 has a new row there, and the
  // focus went with the old one: it goes to the new one's box.
  useLayoutEffect(() => {
    if (changed.current === undefined) return;
    const { id, byKey } = changed.current;
    changed.current = undefined;
    const box = document.getElementById(taskCheckId(id));
    focusOnPage(box);
    // Someone using the mouse stays where they were looking.
    if (byKey && document.activeElement === box) box?.scrollIntoView({ block: "nearest" });
  });

  const setStatus: SetStatus = (task, status) => {
    const byKey = document.activeElement?.matches(":focus-visible") ?? false;
    if (!store.change(task.id, { status })) return;
    changed.current = { id: task.id, byKey };
    // Not one that was finished already: in 已完成 it stays there.
    if (task.status === "open") setInPlace((ids) => new Set(ids).add(task.id));
  };

  return { inPlace, setStatus };
};
