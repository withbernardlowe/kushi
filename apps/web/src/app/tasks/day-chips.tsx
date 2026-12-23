import { type ComponentProps, type ReactNode, useState } from "react";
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
 * 選日期…, the chip after those of `DayChips`: it opens the choice of any other
 * day. Once the task is on one it says which, pressed;
 * a click then lets go of it, if `onLetGo` is given.
 */
export const OtherDayChip = (
  props: {
    readonly today: Day;
    readonly day: Day | null;
    readonly onLetGo: (() => void) | undefined;
    /** Clicked to choose a day, with a pointer or by a key. */
    readonly onPick: (byPointer: boolean) => void;
  } & Pick<ComponentProps<"button">, "aria-haspopup" | "aria-expanded" | "popoverTarget">,
) => {
  const { today, day, onLetGo, onPick, ...opens } = props;
  const other = isOtherDay(day, today);
  return (
    <button
      type="button"
      className="day-chip"
      aria-pressed={other ? true : undefined}
      {...(onLetGo === undefined ? opens : {})}
      onClick={(event) => {
        if (onLetGo === undefined) {
          // A click made by a key counts no presses.
          onPick(event.detail > 0);
          return;
        }
        // Or the button, by then 選日期… again, would open the field.
        event.preventDefault();
        onLetGo();
      }}
    >
      {other ? dayLabel(day, today, "open") : "選日期…"}
    </button>
  );
};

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
  const choose = (chosen: Day | null) => {
    setPicking(undefined);
    props.onChoose(!withNone && chosen === day ? null : chosen);
  };
  return (
    <>
      <DayChips today={today} day={day} onChoose={choose}>
        <OtherDayChip
          today={today}
          day={day}
          onLetGo={isOtherDay(day, today) && !withNone ? () => choose(null) : undefined}
          onPick={(byPointer) =>
            setPicking(picking === undefined ? { withCalendar: byPointer } : undefined)
          }
          aria-expanded={picking !== undefined}
        />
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
