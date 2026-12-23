import type { ReactNode } from "react";
import type { Day, Task, TaskStatus } from "@kushi/core/core/tasks/index.ts";
import { usePhoneLayout } from "../shell/phone-layout.ts";
import { TaskCheck } from "./task-check.tsx";
import { TaskDate, TaskDay } from "./task-date.tsx";
import { TaskMenu } from "./task-menu.tsx";
import { TaskTitle, taskTitleId, type TitleEditing } from "./task-title.tsx";

/** Gives a task another status. */
export type SetStatus = (task: Task, status: TaskStatus) => void;

/** What every task on the task page is shown with, whichever list it is in. */
export type TaskListProps = {
  readonly today: Day;
  /** Absent while tasks cannot be changed. */
  readonly onSetStatus: SetStatus | undefined;
  readonly onDelete: (task: Task) => void;
  readonly titles: TitleEditing;
};

/**
 * A task in a list: its box, its title, its day and its ⋯, each a component
 * of its own. In the phone layout the title, the day under it, opens the
 * task's sheet (`EditTaskSheet`), which has the rest.
 */
export const TaskRow = (
  props: TaskListProps & {
    readonly task: Task;
    /** What the row says in place of the task's day. */
    readonly insteadOfDate?: ReactNode;
  },
) => {
  const { task, today } = props;
  const onSetStatus = props.onSetStatus?.bind(undefined, task);
  const phone = usePhoneLayout();
  if (phone) {
    // Not 今天 again, under the group's name.
    const day =
      props.insteadOfDate ??
      (task.day !== null && task.day !== today && (
        <span className="task-date">
          <TaskDay task={task} today={today} />
        </span>
      ));
    return (
      <li className="task-row" data-task-state={task.status}>
        <TaskCheck task={task} onSetStatus={onSetStatus} />
        <button
          type="button"
          id={taskTitleId(task.id)}
          className="task-open"
          aria-haspopup="dialog"
          onClick={() => props.titles.start(task)}
        >
          <span className="task-title">{task.title}</span>
          {day && <> {day}</>}
        </button>
      </li>
    );
  }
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
