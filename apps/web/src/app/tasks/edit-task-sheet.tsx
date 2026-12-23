import { type RefObject, useId, useEffectEvent, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import type { Day, Task } from "@kushi/core/core/tasks/index.ts";
import { BottomSheet } from "../shell/bottom-sheet.tsx";
import { type BoxLeft, useInPlaceBox } from "../shell/in-place-box.ts";
import { MenuList } from "../shell/menu-list.tsx";
import { SheetDays } from "./day-chips.tsx";
import { taskActions } from "./task-menu.tsx";
import type { SetStatus } from "./task-row.tsx";
import { useTasks, useTaskStore } from "./task-store.ts";
import { continueTyping, taskTitleId, type TitleEditing, typingProps } from "./task-title.tsx";
import { TasksOffNotice } from "./tasks-off-notice.tsx";

type EditTaskProps = {
  readonly task: Task;
  readonly today: Day;
  readonly titles: TitleEditing;
  readonly onSetStatus: SetStatus;
  readonly onDelete: (task: Task) => void;
};

/**
 * What a task's title opens in the phone layout (TaskPage in
 * docs/design-system.md): a Bottom Sheet with the title to edit, the days,
 * and what ⋯ has on a computer. Closing it keeps the title as typed, as
 * leaving the title does there; only Esc in the title lets go of it.
 */
export const EditTaskSheet = (props: EditTaskProps) => {
  const { task, titles } = props;
  const opener = useRef<HTMLElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    opener.current = document.getElementById(taskTitleId(task.id));
  }, [task.id]);
  return (
    <BottomSheet
      label="編輯任務"
      opener={opener}
      onClose={() => {
        titles.keepTyped();
        titles.end(task, true);
      }}
      // The title only while it is being typed: the keyboard comes with it.
      focusOn={() => (titles.typed() === task.title ? content.current : box.current)}
    >
      {(close) => <EditTask {...props} box={box} content={content} close={close} />}
    </BottomSheet>
  );
};

const EditTask = (
  props: EditTaskProps & {
    readonly box: RefObject<HTMLTextAreaElement | null>;
    readonly content: RefObject<HTMLDivElement | null>;
    readonly close: () => void;
  },
) => {
  const { task, titles, box } = props;
  const store = useTaskStore();
  const { off } = useTasks();
  const reasonId = useId();

  /** Closes the sheet, and then has `run` done on the page. */
  const closeThen = (run: () => void) => {
    props.close();
    // Drawn at once: in another group it is another row that takes the focus.
    flushSync(() => {
      // First: until then the page lists what it did, and a task deleted stays there.
      titles.end(task, true);
      run();
    });
  };
  /** The same for what is chosen in the sheet, the title typed kept before it. */
  const choose = (run: (task: Task) => void) => {
    titles.keepTyped();
    // With the title it has by now, for the notice of a deletion.
    const now = store.getSnapshot().file.tasks.find(({ id }) => id === task.id) ?? task;
    closeThen(() => run(now));
  };
  const onEnd = (how: BoxLeft): boolean => {
    if (how === "escape") titles.letGo();
    else if (!titles.keepTyped()) return false;
    closeThen(() => {});
    return true;
  };
  // Not its blur: a tap on a day leaves the title for the sheet, not the sheet.
  const { onKeyDown } = useInPlaceBox({ onEnd }).boxProps;

  // Only as it opens: from then on the box itself has what is typed.
  const goOn = useEffectEvent(() => continueTyping(box.current, titles));
  useLayoutEffect(() => {
    goOn();
  }, []);

  return (
    <div ref={props.content} className="task-sheet" tabIndex={-1}>
      <textarea
        ref={box}
        className="text-field edit-task-title"
        aria-label="任務的標題"
        aria-describedby={off === undefined ? undefined : reasonId}
        rows={1}
        defaultValue={task.title}
        autoComplete="off"
        enterKeyHint="done"
        readOnly={off !== undefined}
        {...typingProps(titles)}
        onKeyDown={onKeyDown}
      />
      {off === undefined ? (
        <>
          {task.status === "open" && (
            <SheetDays
              today={props.today}
              day={task.day}
              withNone
              onChoose={(day) => choose(({ id }) => store.change(id, { day }))}
            />
          )}
          <div className="edit-task-actions">
            <MenuList
              label="這個任務的動作"
              groups={taskActions(task, {
                onSetStatus: (status) => choose((now) => props.onSetStatus(now, status)),
                onDelete: () => choose(props.onDelete),
              })}
              onChoose={(item) => item.run?.()}
            />
          </div>
        </>
      ) : (
        <div id={reasonId}>
          <TasksOffNotice off={off} onRetry={() => void store.read()} />
        </div>
      )}
    </div>
  );
};
