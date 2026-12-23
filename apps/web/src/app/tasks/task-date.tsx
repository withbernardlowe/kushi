import { type Day, dayLabel, type Task } from "@kushi/core/core/tasks/index.ts";

/** The day a task is on, as `dayLabel` says it; nothing for a task on none. */
export const TaskDate = (props: { readonly task: Task; readonly today: Day }) => {
  const { day, status } = props.task;
  if (day === null) return null;
  return (
    <time
      className="task-date"
      dateTime={day}
      data-overdue={status === "open" && day < props.today}
    >
      {dayLabel(day, props.today, status)}
    </time>
  );
};
