import { type ToggleEvent, useEffect, useId, useState } from "react";
import type { Clock } from "@kushi/core/core/saving/index.ts";
import { type Day, dayLabel, quickDays } from "@kushi/core/core/tasks/index.ts";
import { COMES_BACK, useBoxDialog } from "../shell/box-dialog.ts";
import { useComposition } from "../shell/composition.ts";
import { usePopover } from "../shell/use-popover.ts";
import { DayField } from "./day-field.tsx";
import { useTasks, useTaskStore } from "./task-store.ts";
import { TasksOffNotice, tasksOffReason } from "./tasks-off-notice.tsx";
import { useToday } from "./use-today.ts";
import "../styles/tasks.css";
import "../styles/quick-add.css";

/**
 * 快速新增 (Quick Add in docs/design-system.md): a box over whatever is on
 * screen. A title and Enter save a task, on a day if one is chosen, and
 * close it; Esc or a click outside only close it. Either way the person is
 * back where they were writing. While tasks cannot be changed it says why,
 * and what is typed stays. Shown for as long as it is mounted.
 */
export const QuickAdd = (props: {
  readonly clock: Clock;
  /** It closed, a task added or not. */
  readonly onClose: () => void;
}) => {
  const store = useTaskStore();
  const { off } = useTasks();
  const today = useToday(props.clock);
  const [title, setTitle] = useState("");
  const [day, setDay] = useState<Day | null>(null);
  const { box, close, dialogProps } = useBoxDialog(true, props.onClose);
  const { isInputMethodKey, compositionProps } = useComposition();
  const reasonId = useId();
  // Not said while the file is still being read: a task added then waits for it.
  const cannot = off !== undefined && tasksOffReason(off) !== undefined ? off : undefined;

  // The task page may not have been opened yet, or the file changed since.
  useEffect(() => void store.read(), [store]);

  const add = () => {
    if (!store.add(title, day)) return;
    // Not after a second: the app may be closed right after.
    void store.flush();
    close();
  };
  const choose = (chosen: Day | null) => {
    setDay(chosen);
    // What comes next is the title, or its Enter.
    box.current?.focus();
  };

  return (
    <dialog className="dialog quick-add" aria-label="新增任務" {...COMES_BACK} {...dialogProps}>
      <div className="quick-add-head">
        <span className="quick-add-check" aria-hidden="true" />
        <input
          ref={box}
          type="text"
          className="quick-add-box"
          aria-label="新增任務"
          aria-describedby={cannot === undefined ? undefined : reasonId}
          placeholder="新增任務"
          autoComplete="off"
          enterKeyHint="done"
          readOnly={cannot !== undefined}
          value={title}
          onChange={(event) => setTitle(event.currentTarget.value)}
          {...compositionProps}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || isInputMethodKey(event)) return;
            event.preventDefault();
            add();
          }}
        />
      </div>
      {cannot === undefined ? (
        <div className="quick-add-foot">
          <div role="group" aria-label="排日期" className="quick-add-days">
            {quickDays(today).map((quick) => (
              <button
                key={quick.name}
                type="button"
                className="quick-add-day"
                aria-pressed={day === quick.day}
                onClick={() => choose(day === quick.day ? null : quick.day)}
              >
                {quick.name}
              </button>
            ))}
            <OtherDay today={today} day={day} onChoose={choose} />
          </div>
          <span className="quick-add-hint">Enter 新增</span>
        </div>
      ) : (
        <div id={reasonId} className="quick-add-foot">
          <TasksOffNotice
            off={cannot}
            onRetry={() => {
              // The button goes once the tasks are read.
              box.current?.focus();
              void store.read();
            }}
          />
        </div>
      )}
    </dialog>
  );
};

/**
 * 選日期…: any other day, in a date field under the button. Once one is
 * chosen the button says which, pressed, and lets go of it as the others do.
 */
const OtherDay = (props: {
  readonly today: Day;
  readonly day: Day | null;
  readonly onChoose: (day: Day | null) => void;
}) => {
  const { today, day, onChoose } = props;
  const id = useId();
  const { open, setOpen, close, popoverRef } = usePopover();
  const [byPointer, setByPointer] = useState(false);
  const other = day !== null && quickDays(today).every((quick) => quick.day !== day);
  return (
    <>
      <button
        type="button"
        className="quick-add-day"
        {...(other
          ? { "aria-pressed": true }
          : { "aria-haspopup": "dialog", "aria-expanded": open, popoverTarget: id })}
        onClick={(event) => {
          // A click made by a key counts no presses.
          setByPointer(event.detail > 0);
          if (!other) return;
          // Or the button, by then 選日期… again, would open the field.
          event.preventDefault();
          onChoose(null);
        }}
      >
        {other ? dayLabel(day, today, "open") : "選日期…"}
      </button>
      <div
        id={id}
        ref={popoverRef}
        popover="auto"
        role="dialog"
        aria-label="選日期"
        className="menu quick-add-other-day"
        // Once it is on screen: the field takes the focus as it appears.
        onToggle={(event: ToggleEvent<HTMLDivElement>) => setOpen(event.newState === "open")}
      >
        {open && (
          <DayField
            today={today}
            day={day}
            withCalendar={byPointer}
            onChoose={(chosen) => {
              close();
              onChoose(chosen);
            }}
          />
        )}
      </div>
    </>
  );
};
