import { useEffect } from "react";
import type { Clock } from "@kushi/core/core/saving/index.ts";
import { groupTasks, openCount, type Task } from "@kushi/core/core/tasks/index.ts";
import { useNotices } from "../notice/notices.ts";
import { useHeadingFocus } from "../shell/page-focus.ts";
import { usePhoneLayout } from "../shell/phone-layout.ts";
import { deleteTask } from "./delete-task.ts";
import { EditTaskSheet } from "./edit-task-sheet.tsx";
import { FinishedTasks } from "./finished-tasks.tsx";
import { NewTask } from "./new-task.tsx";
import { type TaskListProps, TaskRow } from "./task-row.tsx";
import { useTasks, useTaskStore } from "./task-store.ts";
import { useTaskStatus } from "./use-task-status.ts";
import { useTitleEditing } from "./use-title-editing.ts";
import { useToday } from "./use-today.ts";
import "../styles/tasks.css";

/**
 * The task page (任務頁, TaskPage in docs/design-system.md): what
 * adds tasks (`NewTask`), then 今天, 之後, 沒排日期 and 已完成, each only while it has any.
 */
export const TaskPage = (props: {
  /** Says what today is, and when the next day begins. */
  readonly clock: Clock;
}) => {
  const heading = useHeadingFocus<HTMLHeadingElement>();
  const store = useTaskStore();
  const tasks = useTasks();
  const notices = useNotices();
  // Leaving the page does not wait for the autosave.
  useEffect(() => {
    void store.read();
    return () => void store.flush();
  }, [store]);
  const today = useToday(props.clock);
  const phone = usePhoneLayout();
  const { inPlace, setStatus } = useTaskStatus(store);
  const { titles, listed, editing } = useTitleEditing(store, tasks, today);
  const groups = groupTasks(listed.file, listed.today, inPlace);
  const onDelete = (task: Task) => deleteTask(store, notices, task);
  const shown: TaskListProps = {
    today: listed.today,
    titles,
    onDelete,
    onSetStatus: tasks.off === undefined ? setStatus : undefined,
  };
  return (
    <div className="task-page">
      <h1 ref={heading}>任務</h1>
      <NewTask today={today} />
      <TaskGroup name="今天" tasks={groups.today} {...shown} />
      <TaskGroup name="之後" tasks={groups.later} {...shown} />
      <TaskGroup name="沒排日期" tasks={groups.undated} {...shown} />
      <FinishedTasks tasks={groups.finished} {...shown} />
      {phone && editing !== undefined && (
        <EditTaskSheet
          task={editing}
          today={today}
          titles={titles}
          onSetStatus={setStatus}
          onDelete={onDelete}
        />
      )}
    </div>
  );
};

/** One group: its name, how many of its tasks are still open, and a row for each. */
const TaskGroup = (
  props: TaskListProps & { readonly name: string; readonly tasks: readonly Task[] },
) => {
  const { name, tasks, ...shown } = props;
  if (tasks.length === 0) return null;
  const open = openCount(tasks);
  return (
    <section className="task-group" aria-label={`${name}，${open} 個未完成`}>
      <header className="task-group-head">
        <h2 className="task-group-name">{name}</h2>
        <span className="task-group-count" aria-hidden="true">
          {open}
        </span>
      </header>
      <ul>
        {tasks.map((task) => (
          <TaskRow key={task.id} task={task} {...shown} />
        ))}
      </ul>
    </section>
  );
};
