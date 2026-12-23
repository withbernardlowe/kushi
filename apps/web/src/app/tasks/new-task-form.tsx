import { type ReactNode, type RefObject, useId } from "react";
import type { Day } from "@kushi/core/core/tasks/index.ts";
import { useComposition } from "../shell/composition.ts";
import type { TaskDraft } from "./new-task.tsx";
import { useTasks, useTaskStore } from "./task-store.ts";
import { TasksOffNotice, tasksOffReason } from "./tasks-off-notice.tsx";

/** What is under the box, given how to add the draft, and how to put it on a day. */
type ChoicesOf = (add: () => void, choose: (day: Day | null) => void) => ReactNode;

/** Rendered apart, so that `add` and `choose` are handed on, not run, while rendering. */
const Choices = (props: {
  readonly add: () => void;
  readonly choose: (day: Day | null) => void;
  readonly children: ChoicesOf;
}) => props.children(props.add, props.choose);

/**
 * What Quick Add and the phone's 新增任務 have alike: the box a title is typed
 * into, and what is chosen under it (`children`). Enter adds the task, has it
 * written at once and closes; a blank title does nothing. While tasks cannot
 * be changed it says why in place of the choices, and what is typed stays.
 */
export const NewTaskForm = (props: {
  readonly box: RefObject<HTMLInputElement | null>;
  readonly draft: TaskDraft;
  readonly onDraft: (draft: TaskDraft) => void;
  /** Adds the draft; false when it was not added. */
  readonly onAdd: () => boolean;
  /** Closes what this is in, a task added. */
  readonly close: () => void;
  /** The class of the line with the box, and of what is under it while tasks cannot be changed. */
  readonly headClass: string;
  readonly offClass?: string;
  readonly children: ChoicesOf;
}) => {
  const { box, draft, onDraft } = props;
  const store = useTaskStore();
  const { off } = useTasks();
  const { isInputMethodKey, compositionProps } = useComposition();
  const reasonId = useId();
  // Not said while the file is still being read: a task added then waits for it.
  const cannot = off !== undefined && tasksOffReason(off) !== undefined ? off : undefined;

  const add = () => {
    if (!props.onAdd()) {
      box.current?.focus();
      return;
    }
    // Not after a second: the app may be closed right after.
    void store.flush();
    props.close();
  };
  const choose = (day: Day | null) => {
    onDraft({ ...draft, day });
    // What comes next is the title, or its Enter.
    box.current?.focus();
  };

  return (
    <>
      <div className={props.headClass}>
        <span className="new-task-check" aria-hidden="true" />
        <input
          ref={box}
          type="text"
          className="new-task-box"
          aria-label="新增任務"
          aria-describedby={cannot === undefined ? undefined : reasonId}
          placeholder="新增任務"
          autoComplete="off"
          enterKeyHint="done"
          readOnly={cannot !== undefined}
          value={draft.title}
          onChange={(event) => onDraft({ ...draft, title: event.currentTarget.value })}
          {...compositionProps}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || isInputMethodKey(event)) return;
            event.preventDefault();
            add();
          }}
        />
      </div>
      {cannot === undefined ? (
        <Choices add={add} choose={choose}>
          {props.children}
        </Choices>
      ) : (
        <div id={reasonId} className={props.offClass}>
          <TasksOffNotice
            off={cannot}
            onRetry={() => {
              // The button goes once the tasks are read.
              box.current?.focus();
              void store.read();
            }}
          />
        </div>
      )}
    </>
  );
};
