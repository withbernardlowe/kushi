import type { ReactNode } from "react";
import type { Day, Task, TaskStatus } from "@kushi/core/core/tasks/index.ts";
import { TaskCheck } from "./task-check.tsx";
import { TaskDate } from "./task-date.tsx";
import { TaskMenu } from "./task-menu.tsx";
import { TaskTitle, type TitleEditing } from "./task-title.tsx";

/** Gives a task another status. */
export type SetStatus = (task: Task, status: TaskStatus) => void;

/** A task in a list: its box, its title, its day and its ⋯, each a component of its own. */
export const TaskRow = (props: {
  readonly task: Task;
  readonly today: Day;
  /** Absent while tasks cannot be changed. */
  readonly onSetStatus: SetStatus | undefined;
  readonly onDelete: (task: Task) => void;
  readonly titles: TitleEditing;
  /** What the row says in place of the task's day. */
  readonly insteadOfDate?: ReactNode;
}) => {
  const { task, today } = props;
  const onSetStatus = props.onSetStatus?.bind(undefined, task);
  return (
    <li className="task-row" data-task-state={task.status}>
      <TaskCheck task={task} onSetStatus={onSetStatus} />
      <TaskTitle task={task} editable={onSetStatus !== undefined} titles={props.titles} />
      {props.insteadOfDate ?? <TaskDate task={task} today={today} />}
      {onSetStatus !== undefined && (
        <TaskMenu task={task} onSetStatus={onSetStatus} onDelete={() => props.onDelete(task)} />
      )}
    </li>
  );
};
