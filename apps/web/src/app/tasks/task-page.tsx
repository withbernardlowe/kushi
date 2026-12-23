import { useEffect } from "react";
import type { Clock } from "@kushi/core/core/saving/index.ts";
import { type Day, groupTasks, openCount, type Task } from "@kushi/core/core/tasks/index.ts";
import { useHeadingFocus } from "../shell/page-focus.ts";
import { TaskInput } from "./task-input.tsx";
import { TaskRow } from "./task-row.tsx";
import { useTasks, useTaskStore } from "./task-store.ts";
import { TasksOffNotice } from "./tasks-off-notice.tsx";
import { useToday } from "./use-today.ts";
import "../styles/tasks.css";

/**
 * The task page (任務頁, TaskPage in docs/design-system.md): the box that
 * adds tasks, then 今天, 之後 and 沒排日期, each only while it has any.
 */
export const TaskPage = (props: {
  /** Says what today is, and when the next day begins. */
  readonly clock: Clock;
}) => {
  const heading = useHeadingFocus<HTMLHeadingElement>();
  const store = useTaskStore();
  const { file, off } = useTasks();
  // Leaving the page does not wait for the autosave.
  useEffect(() => {
    void store.read();
    return () => void store.flush();
  }, [store]);
  const today = useToday(props.clock);
  const groups = groupTasks(file, today);
  return (
    <div className="task-page">
      <h1 ref={heading}>任務</h1>
      {off === undefined ? (
        <TaskInput today={today} onAdd={store.add} />
      ) : (
        <TasksOffNotice off={off} onRetry={() => void store.read()} />
      )}
      <TaskGroup name="今天" tasks={groups.today} today={today} />
      <TaskGroup name="之後" tasks={groups.later} today={today} />
      <TaskGroup name="沒排日期" tasks={groups.undated} today={today} />
    </div>
  );
};

/** One group: its name, how many of its tasks are still open, and a row for each. */
const TaskGroup = (props: {
  readonly name: string;
  readonly tasks: readonly Task[];
  readonly today: Day;
}) => {
  if (props.tasks.length === 0) return null;
  const open = openCount(props.tasks);
  return (
    <section className="task-group" aria-label={`${props.name}，${open} 個未完成`}>
      <header className="task-group-head">
        <h2 className="task-group-name">{props.name}</h2>
        <span className="task-group-count" aria-hidden="true">
          {open}
        </span>
      </header>
      <ul>
        {props.tasks.map((task) => (
          <TaskRow key={task.id} task={task} today={props.today} />
        ))}
      </ul>
    </section>
  );
};
