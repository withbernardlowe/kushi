import { type ToggleEvent, useEffect, useId, useState } from "react";
import type { Clock } from "@kushi/core/core/saving/index.ts";
import type { Day } from "@kushi/core/core/tasks/index.ts";
import { COMES_BACK, useBoxDialog } from "../shell/box-dialog.ts";
import { usePopover } from "../shell/use-popover.ts";
import { DayChips, isOtherDay, OtherDayChip } from "./day-chips.tsx";
import { DayField } from "./day-field.tsx";
import { NewTaskForm } from "./new-task-form.tsx";
import type { TaskDraft } from "./new-task.tsx";
import { useTaskStore } from "./task-store.ts";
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
  const today = useToday(props.clock);
  const [draft, setDraft] = useState<TaskDraft>({ title: "", day: null });
  const { day } = draft;
  const { box, close, dialogProps } = useBoxDialog(true, props.onClose);

  // The task page may not have been opened yet, or the file changed since.
  useEffect(() => void store.read(), [store]);

  return (
    <dialog className="dialog quick-add" aria-label="新增任務" {...COMES_BACK} {...dialogProps}>
      <NewTaskForm
        {...{ box, draft, close }}
        onDraft={setDraft}
        onAdd={() => store.add(draft.title, day)}
        headClass="quick-add-head"
        offClass="quick-add-foot"
      >
        {(_add, choose) => (
          <div className="quick-add-foot">
            <DayChips
              today={today}
              day={day}
              onChoose={(chosen) => choose(day === chosen ? null : chosen)}
            >
              <OtherDay today={today} day={day} onChoose={choose} />
            </DayChips>
            <span className="quick-add-hint">Enter 新增</span>
          </div>
        )}
      </NewTaskForm>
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
  const other = isOtherDay(day, today);
  return (
    <>
      <OtherDayChip
        today={today}
        day={day}
        onLetGo={other ? () => onChoose(null) : undefined}
        onPick={setByPointer}
        aria-haspopup="dialog"
        aria-expanded={open}
        popoverTarget={id}
      />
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
