import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { cleanTitle, type Day, type Task, type TasksFile } from "@kushi/core/core/tasks/index.ts";
import { focusOnPage } from "../shell/page-focus.ts";
import { usePhoneLayout } from "../shell/phone-layout.ts";
import { boxBeside, focusOnTasks } from "./task-focus.ts";
import { type TitleEditing, taskTitleId } from "./task-title.tsx";
import type { TasksShown, TaskStore } from "./task-store.ts";

/** What the task page lists its tasks from. */
type Listed = { readonly file: TasksFile; readonly today: Day };

/** A title half edited. */
type Draft = {
  /** The task, as it was when that began. */
  readonly task: Task;
  readonly typed: string;
  /** What is typed but what an input method is still composing. */
  readonly composed: string;
  /** The title saved from it so far, as the app went to the background. */
  readonly saved?: string;
};

/** `file` with the tasks added on this device since, and not taken away again. */
const withAddedHere = (file: TasksFile, now: TasksShown): TasksFile => {
  const listed = new Set(file.tasks.map(({ id }) => id));
  const there = new Set(now.file.tasks.map(({ id }) => id));
  const added = now.added.filter(({ id }) => !listed.has(id) && there.has(id));
  return added.length === 0 ? file : { ...file, tasks: [...file.tasks, ...added] };
};

/**
 * Editing titles on the task page: in the row, or in the phone layout in the
 * task's Bottom Sheet. While one is edited the page lists what
 * it did when that began (`listed`): a change from another device, or
 * midnight, could move the row to another group or take it away, and what is
 * typed, an input method's composition even, would go with it. It shows once
 * the editing ends, which anything else done on the page does first. Only a
 * task added here meanwhile, with Quick Add, shows at once: it is a row more,
 * and moves none. What is typed is kept here, so that it goes on in the other
 * layout's box as the window crosses 720px.
 */
export const useTitleEditing = (
  store: TaskStore,
  now: TasksShown,
  today: Day,
): {
  readonly titles: TitleEditing;
  readonly listed: Listed;
  /** The task being edited, as it was when that began. */
  readonly editing: Task | undefined;
} => {
  const [edited, setEdited] = useState<{ readonly task: Task; readonly listed: Listed }>();
  /** The task whose title takes the focus back, and the box that does if its row is gone. */
  const refocus = useRef<{ readonly id: string; readonly beside: Element | undefined }>(undefined);
  /** What is typed so far. Not state: the page need not be drawn again for each letter. */
  const draft = useRef<Draft>(undefined);

  // Once the title is back in the row, wherever that is by now.
  useLayoutEffect(() => {
    if (refocus.current === undefined || edited !== undefined) return;
    const { id, beside } = refocus.current;
    refocus.current = undefined;
    const title = document.getElementById(taskTitleId(id));
    // Gone: another device deleted it, say, or finished it.
    if (title === null) focusOnTasks(beside);
    else focusOnPage(title);
  });

  /** Has `typed` be the title, or the one it began with when `typed` is blank. */
  const keep = (typed: string): boolean => {
    if (draft.current === undefined) return true;
    const { task, saved = task.title } = draft.current;
    // One line: a pasted line break is a space.
    const title = cleanTitle(typed.replaceAll(/\s*\n\s*/g, " ")) ?? task.title;
    // Against the title it began with: another device may have changed it since.
    if (title === saved) return true;
    if (!store.change(task.id, { title })) return false;
    draft.current = { ...draft.current, saved: title };
    return true;
  };
  const keepTyped = () => keep(draft.current?.typed ?? "");

  // In the background the app may be killed with no more said. What is typed
  // stays in its box; a word half composed is not in the title until it is whole.
  const keepInBackground = () => {
    if (document.visibilityState !== "hidden" || draft.current === undefined) return;
    keep(draft.current.composed);
    void store.flush();
  };
  const onVisibilityChange = useEffectEvent(keepInBackground);
  useEffect(() => {
    const listener = () => onVisibilityChange();
    document.addEventListener("visibilitychange", listener);
    return () => document.removeEventListener("visibilitychange", listener);
  }, []);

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
    keepNow.current();
    draft.current = undefined;
    setEdited(undefined);
  }, [phone]);

  return {
    listed:
      edited === undefined
        ? { file: now.file, today }
        : { ...edited.listed, file: withAddedHere(edited.listed.file, now) },
    editing: edited?.task,
    titles: {
      editing: edited?.task.id,
      start: (task) => {
        draft.current = { task, typed: task.title, composed: task.title };
        setEdited({ task, listed: { file: now.file, today } });
      },
      typed: () => draft.current?.typed,
      onType: (typed, composing) => {
        if (draft.current === undefined) return;
        draft.current = { ...draft.current, typed, ...(composing ? {} : { composed: typed }) };
        // The composition may end only once the app is in the background.
        if (!composing) keepInBackground();
      },
      keepTyped,
      letGo: () => {
        if (draft.current?.saved === undefined) return;
        const { task, saved } = draft.current;
        // Unless another device has given it one more since.
        const current = store.getSnapshot().file.tasks.find(({ id }) => id === task.id);
        if (current?.title === saved) keep(task.title);
      },
      end: ({ id }, focusBack) => {
        draft.current = undefined;
        if (focusBack) refocus.current = { id, beside: boxBeside(id) };
        setEdited(undefined);
      },
    },
  };
};
