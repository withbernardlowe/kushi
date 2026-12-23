import { useLayoutEffect, useRef, useState } from "react";
import { cleanTitle, type Day, type Task, type TasksFile } from "@kushi/core/core/tasks/index.ts";
import { focusOnPage } from "../shell/page-focus.ts";
import { usePhoneLayout } from "../shell/phone-layout.ts";
import { type TitleEditing, taskTitleId } from "./task-title.tsx";
import type { TaskStore } from "./task-store.ts";

/** What the task page lists its tasks from. */
type Listed = { readonly file: TasksFile; readonly today: Day };

/**
 * Editing titles on the task page: in the row, or in the phone layout in the
 * task's Bottom Sheet. While one is edited the page lists what
 * it did when that began (`listed`): a change from another device, or
 * midnight, could move the row to another group or take it away, and what is
 * typed, an input method's composition even, would go with it. It shows once
 * the editing ends, which anything else done on the page does first. What is
 * typed is kept here, so that it goes on in the other layout's box as the
 * window crosses 720px.
 */
export const useTitleEditing = (
  store: TaskStore,
  now: Listed,
): {
  readonly titles: TitleEditing;
  readonly listed: Listed;
  /** The task being edited, as it was when that began. */
  readonly editing: Task | undefined;
} => {
  const [edited, setEdited] = useState<{ readonly task: Task; readonly listed: Listed }>();
  const refocus = useRef<string>(undefined);
  /** What is typed so far. Not state: the page need not be drawn again for each letter. */
  const draft = useRef<{ readonly task: Task; readonly typed: string }>(undefined);

  // Once the title is back in the row, wherever that is by now.
  useLayoutEffect(() => {
    if (refocus.current === undefined || edited !== undefined) return;
    focusOnPage(document.getElementById(taskTitleId(refocus.current)));
    refocus.current = undefined;
  });

  const keepTyped = (): boolean => {
    if (draft.current === undefined) return true;
    const { task, typed } = draft.current;
    // One line: a pasted line break is a space.
    const title = cleanTitle(typed.replaceAll(/\s*\n\s*/g, " "));
    // Against the title it began with: another device may have changed it since.
    if (title === undefined || title === task.title) return true;
    return store.change(task.id, { title });
  };

  // The page put away with the title half edited, by the system's back, say: that is leaving it.
  const keepNow = useRef(keepTyped);
  useLayoutEffect(() => {
    keepNow.current = keepTyped;
  });
  useLayoutEffect(() => () => void keepNow.current(), []);

  // A sheet nothing was typed in only closes as the window gets wide.
  const phone = usePhoneLayout();
  useLayoutEffect(() => {
    if (phone || draft.current === undefined) return;
    if (draft.current.typed !== draft.current.task.title) return;
    draft.current = undefined;
    setEdited(undefined);
  }, [phone]);

  return {
    listed: edited?.listed ?? now,
    editing: edited?.task,
    titles: {
      editing: edited?.task.id,
      start: (task) => {
        draft.current = { task, typed: task.title };
        setEdited({ task, listed: now });
      },
      typed: () => draft.current?.typed,
      onType: (typed) => {
        if (draft.current !== undefined) draft.current = { ...draft.current, typed };
      },
      keepTyped,
      end: ({ id }, byKey) => {
        draft.current = undefined;
        if (byKey) refocus.current = id;
        setEdited(undefined);
      },
    },
  };
};
