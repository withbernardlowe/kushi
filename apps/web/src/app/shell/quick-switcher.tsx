import { useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  createLinkSearch,
  hasNoteNamed,
  type LinkSuggestion,
  type LinkTarget,
  markedPieces,
  type MatchRange,
  SUGGESTION_LIMIT,
  type VaultFiles,
} from "@kushi/core/core/links/index.ts";
import { recentToShow } from "@kushi/core/core/recent-notes/index.ts";
import {
  type CreateNoteError,
  folderOf,
  isNote,
  type NameProblem,
  newNotePath,
  type NotePath,
  nameOf,
  notePathOf,
  type VaultEntry,
  withoutNoteExtension,
} from "@kushi/core/core/vault/index.ts";
import { isCompositionEvent, MATCH_CLASS } from "../../editor/view/index.ts";
import { match, type Result } from "@kushi/core/lib/result/index.ts";
import { type Notices, useNotices } from "../notice/notices.ts";
import { useRecentNotes } from "../vault/recent-notes.ts";
import { useSaving } from "../vault/saving-context.ts";
import { useVault } from "../vault/vault-context.ts";
import { useVaultListing } from "../vault/vault-listing.ts";

/** How the quick switcher shows a note's folder: its path from the root, the root itself as `/`. */
const shownFolder = (path: NotePath): string => folderOf(path) ?? "/";

/**
 * The row offering to create a note named what was typed, listed when no
 * note has that name: where the note goes, or why it cannot be created.
 */
type Creating = { readonly name: string; readonly path: Result<NotePath, NameProblem> };

/** The create row for `query`, or undefined when nothing is typed or a note has the name. */
const creatingFor = (
  query: string,
  current: NotePath | undefined,
  files: VaultFiles | undefined,
  tree: readonly VaultEntry[] | undefined,
): Creating | undefined => {
  const name = query.trim();
  if (name === "" || files === undefined || tree === undefined || hasNoteNamed(files, name)) {
    return undefined;
  }
  return { name, path: newNotePath(name, current, tree) };
};

/** Why the create row cannot be chosen (TextField in docs/design-system.md). */
const problemText = (problem: NameProblem): string =>
  match(problem, {
    BlankName: (): string => "名稱不能是空白。",
    NameWithSlash: () => "名稱不能有「\\」。",
    DotName: () => "名稱不能以「.」開頭。",
    NameTaken: ({ taken }) => `已經有「${withoutNoteExtension(taken)}」。`,
  });

/** Says the note at `path` was not created; it stays until closed. */
const showNotCreated = (notices: Notices, path: NotePath, error: CreateNoteError) => {
  const key = `not-created:${path}`;
  const why = match(error, {
    AlreadyExists: (): string => "那裡已經有同名的檔案，",
    FileNotFound: () => "它的目錄位置上有一個檔案，",
    VaultAccessFailed: () => "",
  });
  notices.show({
    key,
    tone: "warn",
    text: `${why}「${withoutNoteExtension(nameOf(path))}」沒有建立。`,
    actions: [{ label: "關閉", run: () => notices.dismiss(key) }],
  });
};

/** `text`, what matched in it bold. */
const Marked = (props: { readonly text: string; readonly ranges: readonly MatchRange[] }) =>
  markedPieces(props.text, props.ranges).map((piece, index) =>
    piece.matched ? (
      <mark key={index} className={MATCH_CLASS}>
        {piece.text}
      </mark>
    ) : (
      piece.text
    ),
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
    () => new Map<NotePath, LinkTarget>(files?.targets.map((target) => [target.path, target])),
    [files],
  );

/** The notes at `paths` as the search lists notes, those not in the listing left out, nothing marked. */
const unmarked = (
  paths: readonly NotePath[],
  targets: ReadonlyMap<NotePath, LinkTarget>,
): LinkSuggestion[] =>
  paths.flatMap((path) => {
    const target = targets.get(path);
    const name = target?.names[0];
    return target === undefined || name === undefined
      ? []
      : [{ target, name, nameMatches: [], folderMatches: [] }];
  });

/** The first `SUGGESTION_LIMIT` notes of `files` by name, not `open`, the note open now. */
const notesByName = (files: VaultFiles | undefined, open: NotePath | undefined): NotePath[] => {
  const paths: NotePath[] = [];
  for (const { path } of files?.targets ?? []) {
    if (paths.length === SUGGESTION_LIMIT) break;
    if (isNote(path) && path !== open) paths.push(path);
  }
  return paths;
};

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
 * closes it. When no note has the name typed, a last row creates an empty
 * note of that name and opens it, the caret at its start; a name the vault
 * cannot take is said under the list, and the row cannot be chosen. Esc or
 * a click outside close it, the focus back where it was.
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
  const tree = useSyncExternalStore(listing.subscribe, listing.tree);
  const vault = useVault();
  const { openNotes } = useSaving();
  const notices = useNotices();
  const search = useNoteSearch(files);
  const targets = useTargetsByPath(files);
  const recentNotes = useRecentNotes();
  const navigate = useNavigate();
  const { _splat: current } = useParams({ strict: false });
  const openNote = current === undefined ? undefined : notePathOf(current);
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
    if (query.trim() !== "") return search?.search(query) ?? [];
    const recent = unmarked(recentToShow(recentNotes.list(), openNote), targets);
    return recent.length > 0 ? recent : unmarked(notesByName(files, openNote), targets);
  };
  const shown: Shown =
    search === undefined ? { _tag: "Listing" } : { _tag: "Found", notes: found() };
  const notes = shown._tag === "Found" ? shown.notes : [];
  const creating = creatingFor(query, openNote, files, tree);
  /** Where the created note goes, when the create row can be chosen. */
  const creatable = creating?.path._tag === "Ok" ? creating.path.value : undefined;
  const choices = notes.length + (creatable === undefined ? 0 : 1);
  const activeIndex = Math.max(0, Math.min(active, choices - 1));
  const chosen = activeIndex < choices ? activeIndex : undefined;
  const optionId = (index: number) => `${ids}-option-${index}`;
  const problemId = `${ids}-problem`;
  const problem = creating?.path._tag === "Err" ? problemText(creating.path.error) : undefined;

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

  /** Creates an empty note at `path` and opens it, the caret at its start. */
  const create = async (path: NotePath) => {
    close();
    const created = await vault.createNote(path, "");
    match(created, {
      Ok: () => {
        void listing.list();
        openNotes.focusOnceOpen(path);
        void navigate({ to: "/n/$", params: { _splat: path } });
      },
      Err: ({ error }) => showNotCreated(notices, path, error),
    });
  };

  /** Opens the note at `index` of the list, or creates one from the row after them. */
  const choose = (index: number | undefined) => {
    if (index === undefined) return;
    const note = notes[index];
    if (note !== undefined) close(note.target.path);
    else if (creatable !== undefined) void create(creatable);
  };

  const step = (by: number) => setActive(Math.max(0, Math.min(choices - 1, activeIndex + by)));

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
        aria-activedescendant={chosen === undefined ? undefined : optionId(chosen)}
        aria-describedby={problem === undefined ? undefined : problemId}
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
            Enter: () => choose(chosen),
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
            aria-selected={index === chosen}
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
        {creating !== undefined && (
          <li
            id={optionId(notes.length)}
            role="option"
            className="quick-switcher-option quick-switcher-create"
            aria-selected={chosen === notes.length}
            aria-disabled={creatable === undefined}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => choose(notes.length)}
          >
            <span className="quick-switcher-name">建立〈{creating.name}〉</span>
            {creatable !== undefined && (
              <span className="quick-switcher-folder">{shownFolder(creatable)}</span>
            )}
          </li>
        )}
      </ul>
      {shown._tag === "Listing" && <p className="quick-switcher-status">正在列出檔案…</p>}
      {shown._tag === "Found" && notes.length === 0 && creating === undefined && (
        <p className="quick-switcher-status">沒有相符的筆記</p>
      )}
      {problem !== undefined && (
        <p id={problemId} className="quick-switcher-problem">
          {problem}
        </p>
      )}
    </dialog>
  );
};
