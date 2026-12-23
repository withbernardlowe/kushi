import type { Task, TaskStatus } from "@kushi/core/core/tasks/index.ts";
import { MoreIcon } from "../icons.tsx";
import { type ActionItem, ItemsMenuButton } from "../shell/menu-button.tsx";

/** A task's ⋯ and its menu: what is done to a task less often than finishing it. */
export const TaskMenu = (props: {
  readonly task: Task;
  readonly onSetStatus: (status: TaskStatus) => void;
  readonly onDelete: () => void;
}) => {
  const { task, onSetStatus } = props;
  const status: ActionItem =
    task.status === "cancelled"
      ? { label: "改回未完成", run: () => onSetStatus("open") }
      : { label: "標成已取消", run: () => onSetStatus("cancelled") };
  return (
    <ItemsMenuButton
      className="task-more"
      label="這個任務的選單"
      sheetLabel="這個任務的選單"
      sheetTitle={task.title}
      groups={[[status], [{ label: "刪除", danger: true, run: props.onDelete }]]}
    >
      <MoreIcon />
    </ItemsMenuButton>
  );
};
