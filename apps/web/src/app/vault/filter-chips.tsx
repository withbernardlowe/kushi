import { type KeyboardEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type {
  FilterPathSegment,
  NoteListing,
  Subfolder,
} from "@kushi/core/core/note-list/index.ts";
import type { NotePath } from "@kushi/core/core/vault/index.ts";

/** What a chip stands for: a step of the path, 全部 included, or a folder to go down to. */
type Chip = FilterPathSegment | Subfolder;

/** ← → Home End between the chips of a row. */
const moveInRow = (event: KeyboardEvent<HTMLElement>): void => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const chips = Array.from(event.currentTarget.querySelectorAll("button"));
  const index = chips.findIndex((chip) => chip === event.target);
  const to: Record<string, number | undefined> = {
    ArrowLeft: Math.max(index - 1, 0),
    ArrowRight: Math.min(index + 1, chips.length - 1),
    Home: 0,
    End: chips.length - 1,
  };
  const next = to[event.key];
  if (index === -1 || next === undefined) return;
  event.preventDefault();
  chips[next]?.focus();
  // Firefox takes a chip that is partly in view as it is.
  chips[next]?.scrollIntoView({ block: "nearest" });
};

/**
 * A row of filter chips, one Tab stop: the chip last focused while it is
 * there; else the current one, or the first when none is.
 */
const ChipRow = (props: {
  readonly as: "ol" | "ul";
  readonly className: string;
  /** The id of what names the list, when the row is not named by what it is in. */
  readonly labelledBy?: string;
  readonly chips: readonly Chip[];
  /** The chip of the filter folder, if it is in this row. */
  readonly current?: Chip | undefined;
  readonly onChoose: (folder: NotePath | undefined) => void;
}) => {
  const { as: List, chips, current } = props;
  const [focused, setFocused] = useState<Chip | undefined>(undefined);
  const tabStop =
    chips.find((chip) => focused !== undefined && chip.folder === focused.folder) ??
    current ??
    chips[0];
  return (
    // The role is said again for Safari, which drops it from a list drawn without bullets.
    <List
      role="list"
      className={props.className}
      aria-labelledby={props.labelledBy}
      // Firefox has a list that scrolls be a Tab stop of its own; only its chips are.
      tabIndex={-1}
      onKeyDown={moveInRow}
    >
      {chips.map((chip) => (
        <li key={chip.folder ?? ""}>
          <button
            type="button"
            className="filter-chip"
            title={chip.name}
            tabIndex={chip === tabStop ? 0 : -1}
            aria-current={chip === current ? "location" : undefined}
            onClick={() => props.onChoose(chip.folder)}
            onFocus={() => setFocused(chip)}
          >
            {chip.name}
          </button>
        </li>
      ))}
    </List>
  );
};

/**
 * The filter chips (篩選鈕) above the note list: the path to the filter
 * folder, whose earlier segments go back up, and the folders right in it,
 * to go down to. Once one is chosen, or the one with the focus is gone
 * because its folder is, the focus is on the path's last segment.
 */
export const FilterChips = (props: {
  readonly path: NoteListing["path"];
  readonly subfolders: NoteListing["subfolders"];
  readonly onFilter: (folder: NotePath | undefined) => void;
}) => {
  const { path, subfolders } = props;
  const current = path.at(-1);
  const captionId = useId();
  const pathRef = useRef<HTMLElement>(null);
  /** The chip that has the focus, or had it when it was taken away. */
  const focused = useRef<Element | undefined>(undefined);
  const focusCurrent = () => pathRef.current?.querySelector<HTMLElement>("[aria-current]")?.focus();
  const choose = (folder: NotePath | undefined) => {
    flushSync(() => props.onFilter(folder));
    focusCurrent();
  };
  // In the phone layout the path is one row that scrolls: its end, where the list is now, is in view.
  const pathShown = path.map((segment) => segment.name).join("/");
  const scrolledFor = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (scrolledFor.current === pathShown) return;
    scrolledFor.current = pathShown;
    const row = pathRef.current?.querySelector("ol");
    row?.scrollTo({ left: row.scrollWidth });
  }, [pathShown]);
  // A chip taken away leaves the focus on the page's body.
  useLayoutEffect(() => {
    if (focused.current === undefined || focused.current.isConnected) return;
    focused.current = undefined;
    if (document.activeElement === null || document.activeElement === document.body) focusCurrent();
  });
  return (
    <div
      className="filter-chips"
      onFocus={(event) => {
        focused.current = event.target;
      }}
      onBlur={(event) => {
        // The window losing the focus leaves it on the chip.
        if (document.activeElement !== event.target) focused.current = undefined;
      }}
    >
      <nav ref={pathRef} aria-label="目前所在">
        <ChipRow
          as="ol"
          className="filter-chips-path"
          chips={path}
          current={current}
          onChoose={choose}
        />
      </nav>
      {subfolders.length > 0 && (
        <>
          <p id={captionId} className="filter-chips-caption">
            {current?.folder === undefined ? "第一層" : "往下一層"}
          </p>
          {/* Made again for each filter folder, so that it starts at the top. */}
          <ChipRow
            key={current?.folder ?? ""}
            as="ul"
            className="filter-chips-subfolders"
            labelledBy={captionId}
            chips={subfolders}
            onChoose={choose}
          />
        </>
      )}
    </div>
  );
};
