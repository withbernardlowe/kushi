import { flushSync } from "react-dom";
import { type Day, dayLabel, type Task } from "@kushi/core/core/tasks/index.ts";
import { DayButton } from "./day-choice.tsx";
import { useTasks, useTaskStore } from "./task-store.ts";

const buttonIdOf = (task: Task): string => `task-date-${task.id}`;

/** Puts the focus on the task's date where it is now; the page moves only for a keyboard's focus. */
const focusDateOf = (task: Task): void => {
  const date = document.getElementById(buttonIdOf(task));
  date?.focus({ preventScroll: true });
  if (date?.matches(":focus-visible") === true) date.scrollIntoView({ block: "nearest" });
};

/** The day a task is on, as `dayLabel` says it; nothing for a task on no day. */
export const TaskDay = (props: { readonly task: Task; readonly today: Day }) => {
  const { today } = props;
  const { day, status } = props.task;
  if (day === null) return null;
  return (
    <time dateTime={day} data-overdue={status === "open" && day < today}>
      {dayLabel(day, today, status)}
    </time>
  );
};

/**
 * The day a task is on (`TaskDay`). For an open task it is a
 * button that opens the choice of another; for a finished one, or while
 * tasks cannot be changed, only text, and nothing for a task on no day.
 */
export const TaskDate = (props: { readonly task: Task; readonly today: Day }) => {
  const { task, today } = props;
  const { day, status } = task;
  const store = useTaskStore();
  const { off } = useTasks();
  const label = day === null ? "排日期" : dayLabel(day, today, status);
  const time = day !== null && <TaskDay task={task} today={today} />;
  if (status !== "open" || off !== undefined) {
    return time && <span className="task-date">{time}</span>;
  }
  return (
    <DayButton
      id={buttonIdOf(task)}
      className="task-date"
      label={`${label}，「${task.title}」的日期`}
      today={today}
      day={day}
      onChoose={(chosen) => {
        // Drawn at once: in another group it is another button that takes the focus.
        flushSync(() => store.change(task.id, { day: chosen }));
        focusDateOf(task);
      }}
    >
      {time || label}
    </DayButton>
  );
};
