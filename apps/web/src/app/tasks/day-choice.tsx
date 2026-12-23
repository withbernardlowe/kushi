import { type ReactNode, type RefObject, useId, useRef, useState } from "react";
import { type Day, monthAndDay, quickDays } from "@kushi/core/core/tasks/index.ts";
import { BottomSheet } from "../shell/bottom-sheet.tsx";
import { MenuList, type MenuListItem } from "../shell/menu-list.tsx";
import { useMenuButton } from "../shell/use-menu-button.ts";
import { useSheetButton } from "../shell/use-sheet-button.ts";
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
 * The choice of a day (改期的選單, TaskPage in docs/design-system.md), for a
 * popover or a Bottom Sheet: 今天, 明天, 下週一, 選日期… and 不排日期.
 * 選日期… puts a date field (`DayField`) in the menu's place.
 */
export const DayChoice = (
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

/** A button that opens the choice of a day: in a popover, or in a Bottom Sheet in the phone layout. */
export const DayButton = (
  props: DayChoiceProps & {
    /** The button's id, for who has to find it again. */
    readonly id?: string | undefined;
    readonly buttonRef?: RefObject<HTMLButtonElement | null> | undefined;
    readonly className: string;
    /** The button's accessible name. */
    readonly label: string;
    /** The Bottom Sheet's accessible name. */
    readonly sheetLabel: string;
    /** What the day is for: the line at the top of the Bottom Sheet. */
    readonly sheetTitle?: string | undefined;
    /** What the button shows. */
    readonly children: ReactNode;
  },
) => {
  const { today, day, onChoose } = props;
  const ownId = useId();
  const id = props.id ?? ownId;
  const { open, close, buttonProps, menuProps } = useMenuButton();
  const { inSheet, sheetOpen, button, sheetButtonProps, sheetProps } = useSheetButton(
    props.buttonRef,
  );
  const choice = (choose: (day: Day | null) => void) => (
    <DayChoice today={today} day={day} labelledBy={id} onChoose={choose} />
  );
  return (
    <>
      <button
        ref={button}
        type="button"
        id={id}
        className={props.className}
        aria-label={props.label}
        {...(inSheet ? sheetButtonProps : buttonProps)}
      >
        {props.children}
      </button>
      {inSheet ? (
        sheetOpen && (
          <BottomSheet {...sheetProps} label={props.sheetLabel} title={props.sheetTitle}>
            {(closeSheet) =>
              choice((chosen) => {
                closeSheet();
                onChoose(chosen);
              })
            }
          </BottomSheet>
        )
      ) : (
        <div {...menuProps} className="menu day-menu">
          {open &&
            choice((chosen) => {
              onChoose(chosen);
              close();
            })}
        </div>
      )}
    </>
  );
};
