import { type KeyboardEvent, useRef, useState } from "react";
import { type Day, dayLabel } from "@kushi/core/core/tasks/index.ts";
import { isCompositionEvent } from "../../editor/view/index.ts";
import { CalendarIcon, PlusIcon } from "../icons.tsx";
import { DayButton } from "./day-choice.tsx";

/**
 * The box a new task is typed into: Enter adds it and empties the box, which
 * keeps the focus for the next one. A blank title adds nothing. A day can be
 * chosen before that, for the one task.
 */
export const TaskInput = (props: {
  readonly today: Day;
  /** Adds the task, on `day` if any; false when it was not added, and what is typed stays. */
  readonly onAdd: (title: string, day: Day | null) => boolean;
}) => {
  const [title, setTitle] = useState("");
  const [day, setDay] = useState<Day | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const onKeyDown = (event: KeyboardEvent) => {
    // An IME's Enter picks a word: `isCompositionEvent` knows the one Safari
    // sends once the composition is over, too.
    if (event.key !== "Enter" || composing.current || isCompositionEvent(event.nativeEvent)) return;
    event.preventDefault();
    if (!props.onAdd(title, day)) return;
    setTitle("");
    setDay(null);
  };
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
        onChange={(event) => setTitle(event.target.value)}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onKeyDown={onKeyDown}
      />
      <DayButton
        className="task-input-date"
        label={day === null ? dayText : `日期：${dayText}`}
        sheetLabel="新任務的日期"
        today={props.today}
        day={day}
        onChoose={(chosen) => {
          setDay(chosen);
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
