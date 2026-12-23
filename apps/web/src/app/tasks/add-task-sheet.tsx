import { type RefObject, useId, useRef } from "react";
import type { Day } from "@kushi/core/core/tasks/index.ts";
import { BottomSheet } from "../shell/bottom-sheet.tsx";
import { useComposition } from "../shell/composition.ts";
import { SheetDays } from "./day-chips.tsx";
import type { TaskDraft } from "./new-task.tsx";
import { type TasksOff, useTaskStore } from "./task-store.ts";
import { TasksOffNotice, tasksOffReason } from "./tasks-off-notice.tsx";

type AddTaskProps = {
  readonly today: Day;
  readonly draft: TaskDraft;
  readonly onDraft: (draft: TaskDraft) => void;
  /** Adds the draft; false when it was not added. */
  readonly onAdd: () => boolean;
  readonly off: TasksOff | undefined;
  readonly onRetry: () => void;
};

/**
 * 新增任務 in the phone layout (TaskPage in docs/design-system.md): the box,
 * the days and 新增, in a Bottom Sheet above the keyboard. Adding closes it.
 * While tasks cannot be changed it says why, and what is typed stays.
 */
export const AddTaskSheet = (
  props: AddTaskProps & {
    readonly opener: RefObject<HTMLElement | null>;
    readonly onClose: () => void;
  },
) => {
  const box = useRef<HTMLInputElement>(null);
  return (
    <BottomSheet
      label="新增任務"
      opener={props.opener}
      onClose={props.onClose}
      focusOn={() => box.current}
    >
      {(close) => <AddTask {...props} box={box} close={close} />}
    </BottomSheet>
  );
};

const AddTask = (
  props: AddTaskProps & {
    readonly box: RefObject<HTMLInputElement | null>;
    readonly close: () => void;
  },
) => {
  const { box, draft, onDraft, off } = props;
  const store = useTaskStore();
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
  return (
    <div className="task-sheet">
      <div className="add-task-head">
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
        <>
          <SheetDays
            today={props.today}
            day={draft.day}
            withNone={false}
            onChoose={(day) => {
              onDraft({ ...draft, day });
              // What comes next is the title, or its Enter.
              box.current?.focus();
            }}
          />
          <button type="button" className="button button-primary add-task-button" onClick={add}>
            新增
          </button>
        </>
      ) : (
        <div id={reasonId}>
          <TasksOffNotice
            off={cannot}
            onRetry={() => {
              // The button goes once the tasks are read.
              box.current?.focus();
              props.onRetry();
            }}
          />
        </div>
      )}
    </div>
  );
};
