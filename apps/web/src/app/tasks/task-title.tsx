import { useLayoutEffect, useRef } from "react";
import type { Task } from "@kushi/core/core/tasks/index.ts";
import { type BoxLeft, useInPlaceBox } from "../shell/in-place-box.ts";

/** The ID of a task's title in the document, for who puts the focus on it. */
export const taskTitleId = (taskId: string): string => `task-title-${taskId}`;

/** Editing the titles on the task page (`useTitleEditing`). */
export type TitleEditing = {
  /** The task whose title is being edited, if any. */
  readonly editing: string | undefined;
  readonly start: (task: Task) => void;
  /**
   * Keeps `typed` as the title, unless it is blank or as it was. False when
   * it could not be, the tasks being off: it is not in the file then.
   */
  readonly keep: (task: Task, typed: string) => boolean;
  /** Editing is over; `refocus` when it was by a key, so the focus goes back to the title. */
  readonly end: (task: Task, refocus: boolean) => void;
};

/** A task's title, over as many lines as it takes. A click edits it, in its place. */
export const TaskTitle = (props: {
  readonly task: Task;
  /** Whether tasks can be changed: otherwise the title is only looked at. */
  readonly editable: boolean;
  readonly titles: TitleEditing;
}) => {
  const { task, titles } = props;
  // Off meanwhile, what is typed is still there to be copied.
  if (titles.editing === task.id) return <TitleBox task={task} titles={titles} />;
  if (!props.editable) return <span className="task-title">{task.title}</span>;
  return (
    <button
      type="button"
      id={taskTitleId(task.id)}
      className="task-title"
      aria-label={`${task.title}，修改標題`}
      onClick={() => titles.start(task)}
    >
      {task.title}
    </button>
  );
};

/** A title while it is edited. Enter or leaving it keeps what is typed, Esc leaves it as it was. */
const TitleBox = (props: { readonly task: Task; readonly titles: TitleEditing }) => {
  const { task, titles } = props;
  const box = useRef<HTMLTextAreaElement>(null);
  const onEnd = (how: BoxLeft): boolean => {
    // As the box has it: a blur right after a key may come before React knows.
    if (how !== "escape" && !titles.keep(task, box.current?.value ?? "")) return false;
    titles.end(task, how !== "blur");
    return true;
  };
  const { ended, boxProps } = useInPlaceBox({ onEnd });

  useLayoutEffect(() => {
    const element = box.current;
    element?.focus();
    element?.setSelectionRange(element.value.length, element.value.length);
  }, []);

  // The page put away with the title half edited, by the system's back, say: that is leaving it.
  const keepNow = useRef<(typed: string) => void>(undefined);
  useLayoutEffect(() => {
    keepNow.current = (typed) => {
      if (!ended.current) titles.keep(task, typed);
    };
  });
  useLayoutEffect(() => {
    const element = box.current;
    return () => {
      if (element !== null) keepNow.current?.(element.value);
    };
  }, []);

  return (
    <textarea
      ref={box}
      className="task-title-box"
      aria-label="任務的標題"
      rows={1}
      defaultValue={task.title}
      autoComplete="off"
      enterKeyHint="done"
      {...boxProps}
    />
  );
};
