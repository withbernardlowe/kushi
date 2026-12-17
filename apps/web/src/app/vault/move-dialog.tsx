import { useEffect, useId, useRef, useState } from "react";
import {
  type MoveDestination,
  moveDestinations,
  nameOf,
  type NotePath,
  type VaultEntry,
} from "@kushi/core/core/vault/index.ts";
import { isCompositionEvent } from "../../editor/view/index.ts";

/** How the dialog shows a folder: its path from the root, the root itself as `/`. */
const shownFolder = (folder: NotePath | undefined): string => folder ?? "/";

/** The destinations whose shown path has `query` in it, letters in any case. */
const filtered = (destinations: readonly MoveDestination[], query: string): MoveDestination[] => {
  const lower = query.trim().toLowerCase();
  return destinations.filter((destination) =>
    shownFolder(destination.folder).toLowerCase().includes(lower),
  );
};

/** Why a move to `destination` is not made (TextField in docs/design-system.md). */
const takenText = (destination: MoveDestination, taken: string): string =>
  destination.folder === undefined
    ? `最上層已經有「${taken}」。`
    : `「${nameOf(destination.folder)}」裡已經有「${taken}」。`;

type MoveDialogProps = {
  /** What is moved; undefined while the dialog is closed. */
  readonly moving: NotePath | undefined;
  /** The vault as last listed. */
  readonly entries: readonly VaultEntry[];
  /** A folder was chosen, other than the one `moving` is in (undefined for the root). */
  readonly onMove: (from: NotePath, folder: NotePath | undefined) => void;
  /** Closed without moving: Esc, a click outside, 取消, or the folder it is already in. */
  readonly onClose: (path: NotePath) => void;
};

/**
 * 搬移到…: a modal dialog (Dialog in docs/design-system.md) listing every
 * folder of the vault the entry can go to, the root first, filtered as a
 * name is typed. ↑↓ choose a folder, Enter or a click moves there; a folder
 * already holding the name, in any case, is said and not moved to. Esc, a
 * click outside or 取消 close it, leaving everything as it was.
 */
export const MoveDialog = (props: MoveDialogProps) => {
  const { moving, entries } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const ids = useId();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  // Closing once: choosing a folder closes the dialog, which fires `close` too.
  const ended = useRef(false);

  useEffect(() => {
    const element = dialog.current;
    if (moving === undefined || element === null) return;
    ended.current = false;
    setQuery("");
    setActive(0);
    element.showModal();
    // React keeps `autoFocus` to itself, so the dialog would focus its first button.
    box.current?.focus();
  }, [moving]);

  const listed = moving === undefined ? [] : filtered(moveDestinations(entries, moving), query);
  const activeIndex = Math.min(active, listed.length - 1);
  const chosen = listed[activeIndex];
  const optionId = (index: number) => `${ids}-option-${index}`;
  const problemId = `${ids}-problem`;
  const problem = chosen?.taken === undefined ? undefined : takenText(chosen, chosen.taken);

  const end = (destination: MoveDestination | undefined) => {
    if (moving === undefined || ended.current) return;
    ended.current = true;
    dialog.current?.close();
    if (destination === undefined || destination.here) props.onClose(moving);
    else props.onMove(moving, destination.folder);
  };

  const choose = (destination: MoveDestination | undefined) => {
    if (destination === undefined || destination.taken !== undefined) return;
    end(destination);
  };

  const step = (by: number) =>
    setActive(Math.max(0, Math.min(listed.length - 1, activeIndex + by)));

  // The chosen folder stays in sight as ↑↓ go through a long list.
  useEffect(() => {
    document.getElementById(optionId(activeIndex))?.scrollIntoView({ block: "nearest" });
  });

  return (
    <dialog
      ref={dialog}
      className="dialog move-dialog"
      aria-labelledby={`${ids}-title`}
      closedby="any"
      onClose={() => end(undefined)}
    >
      <h1 id={`${ids}-title`} className="dialog-title">
        把「{moving === undefined ? "" : nameOf(moving)}」搬移到…
      </h1>
      <input
        ref={box}
        className="text-field"
        role="combobox"
        aria-label="篩選目錄"
        aria-expanded
        aria-controls={`${ids}-list`}
        aria-autocomplete="list"
        aria-activedescendant={chosen === undefined ? undefined : optionId(activeIndex)}
        aria-describedby={problem === undefined ? undefined : problemId}
        placeholder="輸入目錄名稱篩選"
        value={query}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => {
          setQuery(event.currentTarget.value);
          setActive(0);
        }}
        onKeyDown={(event) => {
          // An input method's keys pick its candidates; they do not choose a folder.
          if (isCompositionEvent(event.nativeEvent)) return;
          const keys: Record<string, (() => void) | undefined> = {
            ArrowDown: () => step(1),
            ArrowUp: () => step(-1),
            Enter: () => choose(chosen),
          };
          const action = keys[event.key];
          if (action === undefined) return;
          event.preventDefault();
          action();
        }}
      />
      <ul id={`${ids}-list`} role="listbox" aria-label="目錄" className="move-dialog-list">
        {listed.map((destination, index) => (
          <li
            key={shownFolder(destination.folder)}
            id={optionId(index)}
            role="option"
            className="move-dialog-option"
            aria-selected={destination === chosen}
            aria-disabled={destination.taken !== undefined}
            // Keeps focus in the box, so typing goes on filtering.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => choose(destination)}
          >
            <span className="move-dialog-folder">{shownFolder(destination.folder)}</span>
            {destination.here && <span className="move-dialog-note">目前所在</span>}
            {destination.taken !== undefined && (
              <span className="move-dialog-note">已經有「{destination.taken}」</span>
            )}
          </li>
        ))}
      </ul>
      {listed.length === 0 && <p className="move-dialog-status">沒有相符的目錄</p>}
      {problem !== undefined && (
        <p id={problemId} className="move-dialog-problem">
          {problem}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" className="button" onClick={() => end(undefined)}>
          取消
        </button>
        <button
          type="button"
          className="button"
          disabled={chosen === undefined || chosen.taken !== undefined}
          onClick={() => choose(chosen)}
        >
          搬移
        </button>
      </div>
    </dialog>
  );
};
