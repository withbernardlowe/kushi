import { useLayoutEffect, useRef, useState } from "react";
import { cleanTitle, type Day, type TasksFile } from "@kushi/core/core/tasks/index.ts";
import { focusOnPage } from "../shell/page-focus.ts";
import { type TitleEditing, taskTitleId } from "./task-title.tsx";
import type { TaskStore } from "./task-store.ts";

/** What the task page lists its tasks from. */
type Listed = { readonly file: TasksFile; readonly today: Day };

/**
 * Editing titles on the task page. While one is edited the page lists what
 * it did when that began (`listed`): a change from another device, or
 * midnight, could move the row to another group or take it away, and what is
 * typed, an input method's composition even, would go with it. It shows once
 * the editing ends, which anything else done on the page does first.
 */
export const useTitleEditing = (
  store: TaskStore,
  now: Listed,
): { readonly titles: TitleEditing; readonly listed: Listed } => {
  const [edited, setEdited] = useState<{ readonly id: string; readonly listed: Listed }>();
  const refocus = useRef<string>(undefined);

  // Once the title is back in the row, wherever that is by now.
  useLayoutEffect(() => {
    if (refocus.current === undefined || edited !== undefined) return;
    focusOnPage(document.getElementById(taskTitleId(refocus.current)));
    refocus.current = undefined;
  });

  return {
    listed: edited?.listed ?? now,
    titles: {
      editing: edited?.id,
      start: ({ id }) => setEdited({ id, listed: now }),
      keep: (task, typed) => {
        // One line: a pasted line break is a space.
        const title = cleanTitle(typed.replaceAll(/\s*\n\s*/g, " "));
        // Against the title it began with: another device may have changed it since.
        if (title === undefined || title === task.title) return true;
        return store.change(task.id, { title });
      },
      end: ({ id }, byKey) => {
        if (byKey) refocus.current = id;
        setEdited(undefined);
      },
    },
  };
};
