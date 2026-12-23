import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import {
  childPath,
  type MoveDestination,
  moveDestinations,
  nameOf,
  type NotePath,
  type VaultEntry,
} from "@kushi/core/core/vault/index.ts";
import { isCompositionEvent } from "../../editor/view/index.ts";
import { useBackCloses } from "../shell/back-closes.ts";
import { useMoveEntry } from "./moving.ts";
import { useVaultListing } from "./vault-listing.ts";

/** What the dialog lists until the vault is first listed. */
const NOTHING_LISTED: readonly VaultEntry[] = [];

/**
 * 搬移到…, the one flow wherever it starts (the file tree's menu, ⋯, the
 * command palette): the dialog for `moving`, and a folder chosen moves it
 * there (`useMoveEntry`: its links rewritten, an open note following it, a
 * notice when it fails). The note open moved, the file tree opens the
 * folders above its new path. What follows is the caller's, by where it
 * started: the file tree focuses the row.
 */
export const MoveEntryDialog = (props: {
  /** What is moved; undefined while the dialog is closed. */
  readonly moving: NotePath | undefined;
  /** The dialog closed, a folder chosen or not: `moving` is to be undefined. */
  readonly onEnd: () => void;
  /** `from` moved to `to`; called before the vault is listed again. */
  readonly onMoved?: (from: NotePath, to: NotePath) => void;
  /** `from` did not move, or a folder only partly; a notice says why. */
  readonly onNotMoved?: (from: NotePath) => void;
  /** Closed without moving. */
  readonly onClose?: (from: NotePath) => void;
}) => {
  const moveEntry = useMoveEntry();
  const listing = useVaultListing();
  const entries = useSyncExternalStore(listing.subscribe, listing.tree) ?? NOTHING_LISTED;
  return (
    <MoveDialog
      moving={props.moving}
      entries={entries}
      onMove={(from, folder) => {
        props.onEnd();
        const to = childPath(folder, nameOf(from));
        void moveEntry(from, to, () => props.onMoved?.(from, to)).then((moved) => {
          if (!moved) props.onNotMoved?.(from);
        });
      }}
      onClose={(from) => {
        props.onEnd();
        props.onClose?.(from);
      }}
    />
  );
};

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
  useBackCloses(() => dialog.current?.close(), moving !== undefined);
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
