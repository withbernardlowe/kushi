import { type ReactNode, useId, useRef, useState } from "react";
import { type Day, monthAndDay, quickDays } from "@kushi/core/core/tasks/index.ts";
import { MenuList, type MenuListItem } from "../shell/menu-list.tsx";
import { useMenuButton } from "../shell/use-menu-button.ts";
import { DayField } from "./day-field.tsx";

/** What a choice of day needs to know, wherever it is shown. */
type DayChoiceProps = {
  readonly today: Day;
  /** The day now; null while there is none. */
  readonly day: Day | null;
  /** A day was chosen, or null: 不排日期. */
  readonly onChoose: (day: Day | null) => void;
};

/**
 * The choice of a day (改期的選單, TaskPage in docs/design-system.md), in a
 * popover: 今天, 明天, 下週一, 選日期… and 不排日期.
 * 選日期… puts a date field (`DayField`) in the menu's place.
 */
const DayChoice = (
  props: DayChoiceProps & {
    /** The id of what names the menu: the button that opens it. */
    readonly labelledBy: string;
  },
) => {
  const { today, day, onChoose } = props;
  const [picking, setPicking] = useState<{ readonly withCalendar: boolean }>();
  const byPointer = useRef(false);

  if (picking !== undefined) {
    return <DayField {...{ today, day, onChoose }} withCalendar={picking.withCalendar} />;
  }
  const groups: readonly (readonly (MenuListItem & { readonly run: () => void })[])[] = [
    [
      ...quickDays(today).map((quick) => ({
        label: quick.name,
        value: monthAndDay(quick.day),
        run: () => onChoose(quick.day),
      })),
      { label: "選日期…", run: () => setPicking({ withCalendar: byPointer.current }) },
    ],
    [{ label: "不排日期", run: () => onChoose(null) }],
  ];
  return (
    <div
      onClickCapture={(event) => {
        // A click made by a key counts no presses.
        byPointer.current = event.detail > 0;
      }}
    >
      <MenuList groups={groups} labelledBy={props.labelledBy} onChoose={({ run }) => run()} />
    </div>
  );
};

/** A button that opens the choice of a day, in a popover. The phone layout has the days in a task's Bottom Sheet instead (`SheetDays`). */
export const DayButton = (
  props: DayChoiceProps & {
    /** The button's id, for who has to find it again. */
    readonly id?: string | undefined;
    readonly className: string;
    /** The button's accessible name. */
    readonly label: string;
    /** What the button shows. */
    readonly children: ReactNode;
  },
) => {
  const ownId = useId();
  const id = props.id ?? ownId;
  const { open, close, buttonProps, menuProps } = useMenuButton();
  return (
    <>
      <button
        type="button"
        id={id}
        className={props.className}
        aria-label={props.label}
        {...buttonProps}
      >
        {props.children}
      </button>
      <div {...menuProps} className="menu day-menu">
        {open && (
          <DayChoice
            today={props.today}
            day={props.day}
            labelledBy={id}
            onChoose={(chosen) => {
              props.onChoose(chosen);
              close();
            }}
          />
        )}
      </div>
    </>
  );
};
