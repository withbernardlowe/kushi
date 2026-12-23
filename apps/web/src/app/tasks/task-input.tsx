import { type KeyboardEvent, useLayoutEffect, useRef } from "react";
import { type Day, dayLabel } from "@kushi/core/core/tasks/index.ts";
import { CalendarIcon, PlusIcon } from "../icons.tsx";
import { useComposition } from "../shell/composition.ts";
import { DayButton } from "./day-choice.tsx";
import type { TaskDraft } from "./new-task.tsx";

/**
 * The box a new task is typed into: Enter adds it and empties the box, which
 * keeps the focus for the next one. A blank title adds nothing. A day can be
 * chosen before that, for the one task.
 */
export const TaskInput = (props: {
  readonly today: Day;
  readonly draft: TaskDraft;
  readonly onDraft: (draft: TaskDraft) => void;
  /** Adds the draft and empties it; when it cannot be added, what is typed stays. */
  readonly onAdd: () => void;
  /** Whether it has the focus as it appears. */
  readonly takesFocus: boolean;
}) => {
  const { draft, onDraft, takesFocus } = props;
  const { title, day } = draft;
  const input = useRef<HTMLInputElement>(null);
  const { isInputMethodKey, compositionProps } = useComposition();
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || isInputMethodKey(event)) return;
    event.preventDefault();
    props.onAdd();
  };
  useLayoutEffect(() => {
    if (takesFocus) input.current?.focus();
  }, [takesFocus]);
  const dayText = day === null ? "排日期" : dayLabel(day, props.today, "open");
  return (
    <div className="task-input">
      <PlusIcon />
      <input
        ref={input}
        type="text"
        aria-label="新增任務"
        placeholder="新增任務"
        autoComplete="off"
        enterKeyHint="done"
        value={title}
        onChange={(event) => onDraft({ ...draft, title: event.target.value })}
        {...compositionProps}
        onKeyDown={onKeyDown}
      />
      <DayButton
        className="task-input-date"
        label={day === null ? dayText : `日期：${dayText}`}
        today={props.today}
        day={day}
        onChoose={(chosen) => {
          onDraft({ ...draft, day: chosen });
          // What comes next is the title, or its Enter.
          input.current?.focus();
        }}
      >
        <CalendarIcon />
        {dayText}
      </DayButton>
    </div>
  );
};
