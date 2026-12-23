import { type KeyboardEvent, useRef, useState } from "react";
import { isCompositionEvent } from "../../editor/view/index.ts";
import { PlusIcon } from "../icons.tsx";

/**
 * The box a new task is typed into: Enter adds it and empties the box, which
 * keeps the focus for the next one. A blank title adds nothing.
 */
export const TaskInput = (props: {
  /** Adds the task; false when it was not added, and what is typed stays. */
  readonly onAdd: (title: string) => boolean;
}) => {
  const [title, setTitle] = useState("");
  const composing = useRef(false);
  const onKeyDown = (event: KeyboardEvent) => {
    // An IME's Enter picks a word: `isCompositionEvent` knows the one Safari
    // sends once the composition is over, too.
    if (event.key !== "Enter" || composing.current || isCompositionEvent(event.nativeEvent)) return;
    event.preventDefault();
    if (props.onAdd(title)) setTitle("");
  };
  return (
    <div className="task-input">
      <PlusIcon />
      <input
        type="text"
        aria-label="新增任務"
        placeholder="新增任務"
        autoComplete="off"
        enterKeyHint="done"
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onKeyDown={onKeyDown}
      />
    </div>
  );
};
