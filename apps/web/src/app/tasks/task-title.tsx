/** A task's title, over as many lines as it takes. */
export const TaskTitle = (props: { readonly title: string }) => (
  <span className="task-title">{props.title}</span>
);
