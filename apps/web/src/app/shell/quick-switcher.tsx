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
import {
  type CommandName,
  findCommands,
  type FoundCommand,
  shortcutLabel,
  commandTitle,
} from "@kushi/core/core/keyboard/index.ts";
import { recentToShow } from "@kushi/core/core/recent-notes/index.ts";
import {
  folderOf,
  isNote,
  type NameProblem,
  nameOf,
  newNotePath,
  type NotePath,
  notePathOf,
  type VaultEntry,
  withoutNoteExtension,
} from "@kushi/core/core/vault/index.ts";
import { isCompositionEvent, MATCH_CLASS, platform } from "../../editor/view/index.ts";
import { match, type Result } from "@kushi/core/lib/result/index.ts";
import { useNotices } from "../notice/notices.ts";
import { showNotCreated } from "../vault/not-created.ts";
import { useRecentNotes } from "../vault/recent-notes.ts";
import { useSaving } from "../vault/saving-context.ts";
import { spacedPath } from "../vault/spaced-path.ts";
import { useVault } from "../vault/vault-context.ts";
import { useVaultListing } from "../vault/vault-listing.ts";
import { useBackCloses } from "./back-closes.ts";
import { useClickOutside } from "./click-outside.ts";
import { availableCommands, type CommandActions, runnable } from "./commands.ts";
import { usePhoneLayout } from "./phone-layout.ts";
import { useTokenSearch } from "./token-search.ts";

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

/** `text`, what matched in it bold. */
const Marked = (props: {
  readonly text: string;
  readonly ranges: readonly MatchRange[];
  /** How each piece is written, when not as it is in `text`. */
  readonly write?: (piece: string) => string;
}) =>
  markedPieces(props.text, props.ranges).map(({ text, matched }, index) => {
    const written = props.write?.(text) ?? text;
    return matched ? (
      <mark key={index} className={MATCH_CLASS}>
        {written}
      </mark>
    ) : (
      written
    );
  });

/** A row's folder; on its own line in the phone layout, `專案 / 搬家` as the note list has it. */
const Folder = (props: {
  readonly path: NotePath;
  readonly ranges?: readonly MatchRange[];
  readonly spaced: boolean;
}) => {
  const shown = shownFolder(props.path);
  return (
    <span className="quick-switcher-folder">
      <Marked
        text={shown}
        ranges={props.ranges ?? []}
        {...(props.spaced && shown !== "/" ? { write: spacedPath } : {})}
      />
    </span>
  );
};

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

/** What the box matches: notes' names (快速切換), or commands' titles (命令面板), after a `>`. */
export type QuickSwitcherMode = "notes" | "commands";

/** What starts the box's text in the command palette. */
const COMMAND_PREFIX = ">";

/** How the box opens: each a new value, so the same key pressed again opens it afresh. */
export type QuickSwitcherOpening = { readonly mode: QuickSwitcherMode };

/** What each mode starts the box with, and what it calls the dialog, the box and the list. */
const MODES = {
  notes: { start: "", dialog: "快速切換", box: "筆記名稱", list: "筆記" },
  commands: { start: COMMAND_PREFIX, dialog: "命令面板", box: "命令名稱", list: "命令" },
} as const satisfies Record<
  QuickSwitcherMode,
  { start: string; dialog: string; box: string; list: string }
>;

/** What the box matches when it holds `query`. */
const modeOf = (query: string): QuickSwitcherMode =>
  query.startsWith(COMMAND_PREFIX) ? "commands" : "notes";

/** The commands the command palette lists: those that can run now, but itself. */
const listedCommands = (actions: CommandActions): readonly CommandName[] =>
  availableCommands(actions).filter((command) => command !== "commandPalette");

type QuickSwitcherProps = {
  /**
   * How it opens: matching notes, or commands with `>` typed; undefined
   * while it is closed. A new opening while it is open starts it over in
   * that mode (⌘P after deleting the `>`).
   */
  readonly opening: QuickSwitcherOpening | undefined;
  /** What the commands do now, those the command palette lists and runs. */
  readonly commands: CommandActions;
  /** It closed, a note or a command chosen or not. */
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
 * A whole path token (路徑代號, `f-…`) typed finds the file it stands for:
 * a note opens as any other, another file only shows its path.
 *
 * 命令面板 (Command Palette) is the same box with a `>` typed first: it
 * matches the titles of the commands that can run now, by the same rules,
 * each with its shortcut; Enter or a click closes it and runs the command.
 * Deleting the `>` goes back to notes, typing one goes to commands.
 *
 * In the phone layout it is search (搜尋), over the whole window above the
 * keyboard: 取消 at the box's right and the system's back close it too.
 */
export const QuickSwitcher = (props: QuickSwitcherProps) => {
  const { opening, commands, onClose } = props;
  const open = opening !== undefined;
  const phone = usePhoneLayout();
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
  /** Whether it is being closed by `close`, whose close event then needs nothing more. */
  const closing = useRef(false);
  /** What had the focus before it opened, to give it back. */
  const before = useRef<Element | null>(null);

  /** The opening the box was last started for. */
  const [started, setStarted] = useState<QuickSwitcherOpening | undefined>(undefined);
  // Started while rendering, not in the effect below: the effect focuses the
  // box, and a key typed right after would land in it before a `>` set there
  // showed, going to notes.
  if (opening !== started) {
    setStarted(opening);
    if (opening !== undefined) {
      const { start } = MODES[opening.mode];
      setTyped(start);
      setQuery(start);
      setActive(0);
    }
  }

  useEffect(() => {
    const element = dialog.current;
    if (opening === undefined || element === null) return;
    if (!element.open) {
      before.current = document.activeElement;
      element.showModal();
    }
    // React keeps `autoFocus` to itself, so the dialog would focus its first control.
    box.current?.focus();
  }, [opening]);

  const mode = modeOf(query);
  const byToken = useTokenSearch(query, files);
  /** The files of the token typed; what a listing since no longer has is left out. */
  const ofToken =
    byToken._tag === "Searched" ? byToken.paths.filter((path) => targets.has(path)) : [];
  const otherFiles = ofToken.filter((path) => !isNote(path));

  const found = (): readonly LinkSuggestion[] => {
    if (mode === "commands") return [];
    if (query.trim() !== "") {
      return [...unmarked(ofToken.filter(isNote), targets), ...(search?.search(query) ?? [])];
    }
    const recent = unmarked(recentToShow(recentNotes.list(), openNote), targets);
    return recent.length > 0 ? recent : unmarked(notesByName(files, openNote), targets);
  };
  const shown: Shown =
    search === undefined ? { _tag: "Listing" } : { _tag: "Found", notes: found() };
  const notes = shown._tag === "Found" ? shown.notes : [];
  const foundCommands: readonly FoundCommand[] =
    mode === "commands"
      ? findCommands(listedCommands(commands), query.slice(COMMAND_PREFIX.length))
      : [];
  // Not while a token is looked for: Enter right after pasting it would create a note.
  const creating =
    mode === "notes" && byToken._tag !== "Searching" && ofToken.length === 0
      ? creatingFor(query, openNote, files, tree)
      : undefined;
  /** Where the created note goes, when the create row can be chosen. */
  const creatable = creating?.path._tag === "Ok" ? creating.path.value : undefined;
  const choices =
    mode === "commands" ? foundCommands.length : notes.length + (creatable === undefined ? 0 : 1);
  const activeIndex = Math.max(0, Math.min(active, choices - 1));
  const chosen = activeIndex < choices ? activeIndex : undefined;
  const optionId = (index: number) => `${ids}-option-${index}`;
  const problemId = `${ids}-problem`;
  const problem = creating?.path._tag === "Err" ? problemText(creating.path.error) : undefined;

  /** Closes it and gives the focus back, then opens `path` if it is not the note open now. */
  const close = (path?: NotePath) => {
    if (!open) return;
    if (dialog.current?.open === true) {
      closing.current = true;
      dialog.current.close();
    }
    if (before.current instanceof HTMLElement) before.current.focus({ preventScroll: true });
    onClose();
    if (path !== undefined && path !== current) {
      void navigate({ to: "/n/$", params: { _splat: path } });
    }
  };
  useBackCloses(close, open);
  const outside = useClickOutside(dialog, () => close());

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

  /** Closes it, the focus given back, then runs `command`: what it opens takes the focus. */
  const run = (command: CommandName) => {
    close();
    runnable(commands, command)?.();
  };

  /** Runs the command at `index`, or opens the note there, or creates one from the row after them. */
  const choose = (index: number | undefined) => {
    if (index === undefined) return;
    if (mode === "commands") {
      const command = foundCommands[index]?.command;
      if (command !== undefined) run(command);
      return;
    }
    const note = notes[index];
    if (note !== undefined) close(note.target.path);
    else if (creatable !== undefined) void create(creatable);
  };

  const step = (by: number) => setActive(Math.max(0, Math.min(choices - 1, activeIndex + by)));

  return (
    <dialog
      ref={dialog}
      className="dialog quick-switcher"
      aria-label={MODES[mode].dialog}
      {...outside}
      // Esc: `close` again, to give the focus back. The event
      // comes later: after a command that opened it again (快速切換…), it is not for now.
      onClose={() => {
        if (closing.current) closing.current = false;
        else close();
      }}
    >
      <div className="quick-switcher-head">
        <input
          ref={box}
          className="text-field quick-switcher-box"
          role="combobox"
          aria-label={MODES[mode].box}
          aria-expanded
          aria-controls={`${ids}-list`}
          aria-autocomplete="list"
          aria-activedescendant={chosen === undefined ? undefined : optionId(chosen)}
          aria-describedby={problem === undefined ? undefined : problemId}
          placeholder="輸入筆記名稱，或打 > 找命令"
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
        {phone && (
          <button type="button" className="quick-switcher-cancel" onClick={() => close()}>
            取消
          </button>
        )}
      </div>
      <ul
        id={`${ids}-list`}
        role="listbox"
        aria-label={MODES[mode].list}
        className="quick-switcher-list"
      >
        {foundCommands.map(({ command, titleMatches }, index) => {
          const shortcut = shortcutLabel(command, platform());
          return (
            <li
              key={command}
              id={optionId(index)}
              role="option"
              className="quick-switcher-option"
              aria-selected={index === chosen}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => run(command)}
            >
              <span className="quick-switcher-name">
                <Marked text={commandTitle(command)} ranges={titleMatches} />
              </span>
              {shortcut !== "" && <span className="quick-switcher-shortcut">{shortcut}</span>}
            </li>
          );
        })}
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
            <Folder path={note.target.path} ranges={note.folderMatches} spaced={phone} />
          </li>
        ))}
        {otherFiles.map((path) => (
          <li
            key={path}
            role="option"
            className="quick-switcher-option quick-switcher-file"
            aria-selected={false}
            aria-disabled
            onMouseDown={(event) => event.preventDefault()}
          >
            <span className="quick-switcher-name">{nameOf(path)}</span>
            <Folder path={path} spaced={phone} />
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
            {creatable !== undefined && <Folder path={creatable} spaced={phone} />}
          </li>
        )}
      </ul>
      {mode === "commands" && foundCommands.length === 0 && (
        <p className="quick-switcher-status">沒有相符的命令</p>
      )}
      {mode === "notes" && shown._tag === "Listing" && (
        <p className="quick-switcher-status">正在列出檔案…</p>
      )}
      {mode === "notes" &&
        shown._tag === "Found" &&
        notes.length === 0 &&
        otherFiles.length === 0 &&
        creating === undefined && (
          <p className="quick-switcher-status">
            {byToken._tag === "Searching" ? "正在找檔案…" : "沒有相符的筆記"}
          </p>
        )}
      {problem !== undefined && (
        <p id={problemId} className="quick-switcher-problem">
          {problem}
        </p>
      )}
    </dialog>
  );
};
