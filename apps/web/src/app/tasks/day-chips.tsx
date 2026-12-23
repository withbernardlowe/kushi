import { type ReactNode, useState } from "react";
import { type Day, dayLabel, quickDays } from "@kushi/core/core/tasks/index.ts";
import { DayField } from "./day-field.tsx";

/** Whether `day` is one that `DayChips` has no chip for. */
export const isOtherDay = (day: Day | null, today: Day): day is Day =>
  day !== null && quickDays(today).every((quick) => quick.day !== day);

/** The days a task is put on most, side by side, the one it is on pressed; `children` are the chips after them. */
export const DayChips = (props: {
  readonly today: Day;
  readonly day: Day | null;
  readonly onChoose: (day: Day) => void;
  readonly children: ReactNode;
}) => (
  <div role="group" aria-label="排日期" className="day-chips">
    {quickDays(props.today).map((quick) => (
      <button
        key={quick.name}
        type="button"
        className="day-chip"
        aria-pressed={props.day === quick.day}
        onClick={() => props.onChoose(quick.day)}
      >
        {quick.name}
      </button>
    ))}
    {props.children}
  </div>
);

/**
 * The choice of a day in a Bottom Sheet (TaskPage in docs/design-system.md):
 * the chips, and 選日期…, whose date field opens under them. Not in a
 * popover: a keyboard on the screen would be over it.
 */
export const SheetDays = (props: {
  readonly today: Day;
  readonly day: Day | null;
  /**
   * Whether 不排日期 is a chip of its own, for a task that is there already.
   * Without it, the day chosen is let go of by another tap on it.
   */
  readonly withNone: boolean;
  readonly onChoose: (day: Day | null) => void;
}) => {
  const { today, day, withNone } = props;
  const [picking, setPicking] = useState<{ readonly withCalendar: boolean }>();
  const other = isOtherDay(day, today);
  const letsGo = other && !withNone;
  const choose = (chosen: Day | null) => {
    setPicking(undefined);
    props.onChoose(!withNone && chosen === day ? null : chosen);
  };
  return (
    <>
      <DayChips today={today} day={day} onChoose={choose}>
        <button
          type="button"
          className="day-chip"
          aria-pressed={other ? true : undefined}
          aria-expanded={letsGo ? undefined : picking !== undefined}
          onClick={(event) => {
            if (letsGo) choose(null);
            else if (picking !== undefined) setPicking(undefined);
            // A click made by a key counts no presses.
            else setPicking({ withCalendar: event.detail > 0 });
          }}
        >
          {other ? dayLabel(day, today, "open") : "選日期…"}
        </button>
        {withNone && (
          <button
            type="button"
            className="day-chip"
            aria-pressed={day === null}
            onClick={() => choose(null)}
          >
            不排日期
          </button>
        )}
      </DayChips>
      {picking !== undefined && (
        <DayField
          today={today}
          day={day}
          withCalendar={picking.withCalendar}
          onChoose={(chosen) => {
            setPicking(undefined);
            props.onChoose(chosen);
          }}
        />
      )}
    </>
  );
};
