import { useEffect, useId, useLayoutEffect, useRef } from "react";
import type { Day } from "@kushi/core/core/tasks/index.ts";
import { tryCatch } from "@kushi/core/lib/result/index.ts";
import { onTouchScreen } from "../shell/touch-screen.ts";

/**
 * Any day from today on, in the browser's own date field, focused as it
 * appears. A day picked in its calendar is chosen at once. One typed is not,
 * as half a date can be a date already (「1/3」 on the way to 「1/30」): it
 * waits for Enter or the button, as does one on a touch screen, where the
 * system's wheels change the day at every turn.
 */
export const DayField = (props: {
  readonly today: Day;
  /** The day to start from; one gone by, or none, starts from today. */
  readonly day: Day | null;
  /** Whether to open the browser's calendar too, as a click asks for. */
  readonly withCalendar: boolean;
  readonly onChoose: (day: Day) => void;
}) => {
  const { today, day, withCalendar, onChoose } = props;
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const typed = useRef(false);

  useLayoutEffect(() => {
    input.current?.focus();
    if (!withCalendar) return;
    // Refused when the click is too long ago: the field itself opens it as well.
    tryCatch(
      () => input.current?.showPicker(),
      () => undefined,
    );
  }, [withCalendar]);

  const choose = () => {
    const field = input.current;
    if (field !== null && field.value !== "" && field.reportValidity()) onChoose(field.value);
  };
  // The DOM's own `change`: React's also comes for each day passed on the
  // way through the calendar with the arrow keys.
  useEffect(() => {
    const field = input.current;
    const onChange = () => {
      if (!typed.current && !onTouchScreen() && field?.validity.valid === true) choose();
    };
    field?.addEventListener("change", onChange);
    return () => field?.removeEventListener("change", onChange);
  });

  return (
    <form
      className="day-field"
      onSubmit={(event) => {
        event.preventDefault();
        choose();
      }}
    >
      <label htmlFor={id}>日期</label>
      <input
        ref={input}
        id={id}
        className="text-field"
        type="date"
        required
        min={today}
        // Without it the year takes six digits.
        max="9999-12-31"
        defaultValue={day !== null && day > today ? day : today}
        onKeyDown={() => {
          typed.current = true;
        }}
      />
      <button type="submit" className="button">
        排到這天
      </button>
    </form>
  );
};
