import {
  type ChangeEvent,
  type CompositionEvent,
  useEffectEvent,
  useLayoutEffect,
  useRef,
} from "react";
import type { Task } from "@kushi/core/core/tasks/index.ts";
import { type BoxLeft, useInPlaceBox } from "../shell/in-place-box.ts";

/** The ID of a task's title in the document, for who puts the focus on it. */
export const taskTitleId = (taskId: string): string => `task-title-${taskId}`;

/** Editing the titles on the task page (`useTitleEditing`). */
export type TitleEditing = {
  /** The task whose title is being edited, if any. */
  readonly editing: string | undefined;
  readonly start: (task: Task) => void;
  /** What is typed so far, for the box that shows it; undefined while none is edited. */
  readonly typed: () => string | undefined;
  /** Tells what is typed; `composing` while the end of it is an input method's, half composed. */
  readonly onType: (typed: string, composing: boolean) => void;
  /**
   * Keeps what is typed as the title, unless it is blank or as it was. False
   * when it could not be, the tasks being off: it is not in the file then.
   */
  readonly keepTyped: () => boolean;
  /** Lets go of what is typed (Esc): the title is again as it was when the editing began. */
  readonly letGo: () => void;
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

/** Has a box tell what is typed in it: spread it on the box. */
export const typingProps = (titles: TitleEditing) => ({
  onChange: ({ currentTarget, nativeEvent }: ChangeEvent<HTMLTextAreaElement>) =>
    titles.onType(
      currentTarget.value,
      nativeEvent instanceof InputEvent && nativeEvent.isComposing,
    ),
  onCompositionEnd: ({ currentTarget }: CompositionEvent<HTMLTextAreaElement>) =>
    titles.onType(currentTarget.value, false),
});

/** Has a box go on from what is typed so far, the caret at its end: in the other layout's box, it may be. */
export const continueTyping = (box: HTMLTextAreaElement | null, titles: TitleEditing): void => {
  if (box === null) return;
  box.value = titles.typed() ?? box.value;
  box.setSelectionRange(box.value.length, box.value.length);
};

/** A title while it is edited. Enter or leaving it keeps what is typed, Esc leaves it as it was. */
const TitleBox = (props: { readonly task: Task; readonly titles: TitleEditing }) => {
  const { task, titles } = props;
  const box = useRef<HTMLTextAreaElement>(null);
  const onEnd = (how: BoxLeft): boolean => {
    if (how === "escape") titles.letGo();
    else if (!titles.keepTyped()) return false;
    titles.end(task, how !== "blur");
    return true;
  };
  const { boxProps } = useInPlaceBox({ onEnd });

  // Only as it opens: from then on the box itself has what is typed.
  const goOn = useEffectEvent(() => continueTyping(box.current, titles));
  useLayoutEffect(() => {
    goOn();
    box.current?.focus();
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
      {...typingProps(titles)}
      {...boxProps}
    />
  );
};
