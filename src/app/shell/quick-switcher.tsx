import { useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  createLinkSearch,
  type LinkSuggestion,
  type LinkTarget,
  markedPieces,
  type MatchRange,
  type VaultFiles,
} from "../../core/links/index.ts";
import { recentToShow } from "../../core/recent-notes/index.ts";
import { folderOf, type NotePath } from "../../core/vault/index.ts";
import { isCompositionEvent } from "../../editor/view/index.ts";
import { useRecentNotes } from "../vault/recent-notes.ts";
import { useVaultListing } from "../vault/vault-listing.ts";

/** How the quick switcher shows a note's folder: its path from the root, the root itself as `/`. */
const shownFolder = (path: NotePath): string => folderOf(path) ?? "/";

/** `text`, what matched in it bold. */
const Marked = (props: { readonly text: string; readonly ranges: readonly MatchRange[] }) =>
  markedPieces(props.text, props.ranges).map((piece, index) =>
    piece.matched ? <mark key={index}>{piece.text}</mark> : piece.text,
  );

/** What the quick switcher lists: nothing yet while the vault is first listed, then the notes found. */
type Shown =
  | { readonly _tag: "Listing" }
  | { readonly _tag: "Found"; readonly notes: readonly LinkSuggestion[] };

/** The notes-only search over `files`, made once per listing. */
const useNoteSearch = (files: VaultFiles | undefined) =>
  useMemo(
    () => (files === undefined ? undefined : createLinkSearch(files, { notesOnly: true })),
    [files],
  );

/** Every file of a listing by its path, made once per listing. */
const useTargetsByPath = (files: VaultFiles | undefined) =>
  useMemo(
    () => new Map<string, LinkTarget>(files?.targets.map((target) => [target.path, target])),
    [files],
  );

/** The recent notes as the search lists notes, those not in the listing left out, nothing marked. */
const recentSuggestions = (
  recent: readonly string[],
  targets: ReadonlyMap<string, LinkTarget>,
): LinkSuggestion[] =>
  recent.flatMap((path) => {
    const target = targets.get(path);
    const name = target?.names[0];
    return target === undefined || name === undefined
      ? []
      : [{ target, name, nameMatches: [], folderMatches: [] }];
  });

type QuickSwitcherProps = {
  /** Whether it is open. */
  readonly open: boolean;
  /** It closed, a note chosen or not. */
  readonly onClose: () => void;
};

/**
 * 快速切換 (Quick Switcher, QuickSwitcher in docs/design-system.md): a modal
 * dialog with a box to type a note's name into and the notes matching it
 * under it, found as the link suggestions find files (ADR 0006), notes only.
 * With nothing typed it lists the recent notes, not the one open now, so
 * Enter goes back to the note before; until there are any, notes by name.
 * ↑↓ choose a note, Enter or a click opens it; the note open now only
 * closes it. Esc or a click outside close it, the focus back where it was.
 * While an IME composes, its keys are its own and the list waits for the
 * composition to end.
 */
export const QuickSwitcher = (props: QuickSwitcherProps) => {
  const { open, onClose } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const ids = useId();
  const listing = useVaultListing();
  const files = useSyncExternalStore(listing.subscribe, listing.files);
  const search = useNoteSearch(files);
  const targets = useTargetsByPath(files);
  const recentNotes = useRecentNotes();
  const navigate = useNavigate();
  const { _splat: current } = useParams({ strict: false });
  /** What the box shows, a composition in progress included. */
  const [typed, setTyped] = useState("");
  /** What the list is filtered by: what was typed, as of the last composition's end. */
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const composing = useRef(false);
  /** What had the focus before it opened, to give it back. */
  const before = useRef<Element | null>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!open || element === null) return;
    before.current = document.activeElement;
    setTyped("");
    setQuery("");
    setActive(0);
    element.showModal();
    // React keeps `autoFocus` to itself, so the dialog would focus its first control.
    box.current?.focus();
  }, [open]);

  const found = (): readonly LinkSuggestion[] => {
    const recent =
      query.trim() === ""
        ? recentSuggestions(recentToShow(recentNotes.list(), current), targets)
        : [];
    return recent.length > 0 ? recent : (search?.search(query) ?? []);
  };
  const shown: Shown =
    search === undefined ? { _tag: "Listing" } : { _tag: "Found", notes: found() };
  const notes = shown._tag === "Found" ? shown.notes : [];
  const activeIndex = Math.max(0, Math.min(active, notes.length - 1));
  const chosen = notes[activeIndex];
  const optionId = (index: number) => `${ids}-option-${index}`;

  /** Closes it and gives the focus back, then opens `path` if it is not the note open now. */
  const close = (path?: NotePath) => {
    if (!open) return;
    dialog.current?.close();
    if (before.current instanceof HTMLElement) before.current.focus({ preventScroll: true });
    onClose();
    if (path !== undefined && path !== current) {
      void navigate({ to: "/n/$", params: { _splat: path } });
    }
  };

  const step = (by: number) => setActive(Math.max(0, Math.min(notes.length - 1, activeIndex + by)));

  return (
    <dialog
      ref={dialog}
      className="dialog quick-switcher"
      aria-label="快速切換"
      closedby="any"
      // Esc, a click outside: `close` again, to give the focus back.
      onClose={() => close()}
    >
      <input
        ref={box}
        className="text-field quick-switcher-box"
        role="combobox"
        aria-label="筆記名稱"
        aria-expanded
        aria-controls={`${ids}-list`}
        aria-autocomplete="list"
        aria-activedescendant={chosen === undefined ? undefined : optionId(activeIndex)}
        placeholder="輸入筆記名稱"
        value={typed}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => {
          setTyped(event.currentTarget.value);
          if (composing.current) return;
          setQuery(event.currentTarget.value);
          setActive(0);
        }}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={(event) => {
          composing.current = false;
          setQuery(event.currentTarget.value);
          setActive(0);
        }}
        onKeyDown={(event) => {
          // An input method's keys pick its candidates; they do not choose a note.
          if (composing.current || isCompositionEvent(event.nativeEvent)) return;
          const keys: Record<string, (() => void) | undefined> = {
            ArrowDown: () => step(1),
            ArrowUp: () => step(-1),
            Enter: () => {
              if (chosen !== undefined) close(chosen.target.path);
            },
          };
          const action = keys[event.key];
          if (action === undefined) return;
          event.preventDefault();
          action();
        }}
      />
      <ul id={`${ids}-list`} role="listbox" aria-label="筆記" className="quick-switcher-list">
        {notes.map((note, index) => (
          <li
            key={note.target.path}
            id={optionId(index)}
            role="option"
            className="quick-switcher-option"
            aria-selected={index === activeIndex}
            // Keeps focus in the box, so typing goes on filtering.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => close(note.target.path)}
          >
            <span className="quick-switcher-name">
              <Marked text={note.name.text} ranges={note.nameMatches} />
            </span>
            <span className="quick-switcher-folder">
              <Marked text={shownFolder(note.target.path)} ranges={note.folderMatches} />
            </span>
          </li>
        ))}
      </ul>
      {shown._tag === "Listing" && <p className="quick-switcher-status">正在列出檔案…</p>}
      {shown._tag === "Found" && notes.length === 0 && (
        <p className="quick-switcher-status">沒有相符的筆記</p>
      )}
    </dialog>
  );
};
