import type { TaskStatus } from "@kushi/core/core/tasks/index.ts";

const STATUS_NAMES: Readonly<Record<TaskStatus, string>> = {
  open: "未完成",
  done: "已完成",
  cancelled: "已取消",
};

/** A task's box, with a check once it is done and a dash once it is cancelled, as a task line has. */
export const TaskCheck = (props: { readonly status: TaskStatus }) => (
  <span className="task-check" role="img" aria-label={STATUS_NAMES[props.status]} />
);
