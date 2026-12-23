import type { Day, Task } from "@kushi/core/core/tasks/index.ts";
import { TaskCheck } from "./task-check.tsx";
import { TaskDate } from "./task-date.tsx";
import { TaskTitle } from "./task-title.tsx";

/** A task in a list: its box, its title and its day, each a component of its own. */
export const TaskRow = (props: { readonly task: Task; readonly today: Day }) => {
  const { task, today } = props;
  return (
    <li className="task-row" data-task-state={task.status}>
      <TaskCheck status={task.status} />
      <TaskTitle title={task.title} />
      <TaskDate task={task} today={today} />
    </li>
  );
};
