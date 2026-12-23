import { createFileRoute } from "@tanstack/react-router";
import { TaskPage } from "../tasks/task-page.tsx";

/** The task page (任務頁) of the vault open, in the main area. */
const Tasks = () => {
  const { clock } = Route.useRouteContext();
  return <TaskPage now={clock.now} />;
};

export const Route = createFileRoute("/tasks")({ component: Tasks });
