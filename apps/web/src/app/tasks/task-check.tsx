import type { Task, TaskStatus } from "@kushi/core/core/tasks/index.ts";

const STATUS_NAMES: Readonly<Record<TaskStatus, string>> = {
  open: "未完成",
  done: "已完成",
  cancelled: "已取消",
};

/** The ID of a task's box in the document, for who puts the focus on it. */
export const taskCheckId = (taskId: string): string => `task-check-${taskId}`;

/**
 * A task's box, with a check once it is done and a dash once it is cancelled,
 * as a task line has. Clicked, an open task is done and any other is open again.
 */
export const TaskCheck = (props: {
  readonly task: Task;
  /** Absent while tasks cannot be changed: the box is then only looked at. */
  readonly onSetStatus: ((status: TaskStatus) => void) | undefined;
}) => {
  const { task, onSetStatus } = props;
  const { id, title, status } = task;
  if (onSetStatus === undefined) {
    return <span className="task-check" role="img" aria-label={STATUS_NAMES[status]} />;
  }
  return (
    <button
      type="button"
      id={taskCheckId(id)}
      className="task-check"
      role="checkbox"
      aria-checked={status !== "open"}
      // Checked is taken for done; a cancelled one has to say so.
      aria-label={status === "cancelled" ? `${title}，${STATUS_NAMES.cancelled}` : title}
      onClick={() => onSetStatus(status === "open" ? "done" : "open")}
    />
  );
};
