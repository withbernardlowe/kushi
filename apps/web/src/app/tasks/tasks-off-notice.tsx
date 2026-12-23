import { taskStorePath } from "@kushi/core/core/tasks/index.ts";
import { match } from "@kushi/core/lib/result/index.ts";
import type { TasksOff } from "./task-store.ts";

/** Why the tasks cannot be read or changed, in words; undefined while they are still being read. */
export const tasksOffReason = (off: TasksOff): string | undefined =>
  match(off, {
    NotRead: () => undefined,
    ReadFailed: () => "沒辦法讀取任務。",
    NewerTasksFile: ({ file }) =>
      file === undefined
        ? "這裡的任務是較新版本的 Kushi 存的，這個版本讀不懂。更新 Kushi 之後就能用。"
        : "這裡的任務是較新版本的 Kushi 存的，現在只能看。更新 Kushi 之後就能修改。",
    UnreadableTasksFile: ({ problem }) => {
      const what =
        problem._tag === "NotJson"
          ? "不是完整的 JSON"
          : `格式不對${problem.where === "" ? "" : `（${problem.where}）`}`;
      return `讀不懂任務檔案「${taskStorePath}」：${what}。Kushi 不會改動它，修好之後再試一次。`;
    },
  });

/** In place of the box that adds tasks, while they cannot be changed: why, and 再試一次. */
export const TasksOffNotice = (props: { readonly off: TasksOff; readonly onRetry: () => void }) => {
  const reason = tasksOffReason(props.off);
  if (reason === undefined) return <p className="tasks-off">正在讀取任務…</p>;
  return (
    <div className="tasks-off" role="alert">
      <p>{reason}</p>
      {props.off._tag !== "NewerTasksFile" && (
        <button type="button" className="button" onClick={props.onRetry}>
          再試一次
        </button>
      )}
    </div>
  );
};
