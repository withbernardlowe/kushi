import {
  createLinkSearch,
  type LinkSearch,
  type LinkSuggestion,
  linkTextOf,
  markedPieces,
  type MatchRange,
  sharesName,
  type VaultFiles,
} from "@kushi/core/core/links/index.ts";
import { folderOf, isNote, splitExtension } from "@kushi/core/core/vault/index.ts";
import { type EditorState, type LinkQuery, linkQueryAt } from "@kushi/core/editor/core/index.ts";
import { characterBox, lineElementsOf } from "./dom-position.ts";
import { isCompositionEvent } from "./input.ts";

/**
 * The vault's files as the editor reads them for its link suggestions:
 * always from memory, never from the adapter (ADR 0006).
 */
export type LinkFiles = {
  /** The files as last listed; undefined until the vault is first listed. */
  readonly current: () => VaultFiles | undefined;
  /** Calls `listener` each time the files are listed again. Returns a function that unsubscribes. */
  readonly onChange: (listener: () => void) => () => void;
};

/** `files`, listed once and never again: a vault nothing changes. */
export const fixedLinkFiles = (files: VaultFiles): LinkFiles => ({
  current: () => files,
  onChange: () => () => {},
});

/** The floating list of link suggestions (LinkSuggest in docs/design-system.md, see editor.css). */
export const LINK_SUGGESTIONS_CLASS = "kushi-link-suggestions";

/** The row shown instead of candidates: listing the files, nothing matches. */
export const SUGGESTION_STATUS_CLASS = `${LINK_SUGGESTIONS_CLASS}-status`;

/** One candidate's row. */
const SUGGESTION_OPTION_CLASS = `${LINK_SUGGESTIONS_CLASS}-option`;

/** A candidate's name, as listed. */
export const SUGGESTION_NAME_CLASS = `${LINK_SUGGESTIONS_CLASS}-name`;

/** The extension of a candidate other than a note, drawn faint inside its name. */
const SUGGESTION_EXTENSION_CLASS = `${LINK_SUGGESTIONS_CLASS}-ext`;

/** A candidate's folder, shown when files of the same name are in other folders. */
export const SUGGESTION_FOLDER_CLASS = `${LINK_SUGGESTIONS_CLASS}-folder`;

/** What the editor gives the link suggestions. */
export type LinkSuggestionsHost = {
  readonly files: LinkFiles;
  /** The editor's state as the model has it. */
  readonly state: () => EditorState;
  /** Whether an IME composition is in progress: the list then stays as it was. */
  readonly composing: () => boolean;
  /** Writes `linkText` in place of the link name being typed (the `CompleteLink` intent). */
  readonly complete: (linkText: string) => void;
};

/** What the list shows while open. */
type Shown =
  | { readonly _tag: "Listing" }
  | { readonly _tag: "Suggestions"; readonly suggestions: readonly LinkSuggestion[] };

const hasModifier = (event: KeyboardEvent): boolean =>
  event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;

/** Whether the list shows suggestions to choose from. */
const choosesIn = (shown: Shown): boolean =>
  shown._tag === "Suggestions" && shown.suggestions.length > 0;

/** Whether two showings list the same rows (a search returns the same array for the same query). */
const sameShown = (a: Shown, b: Shown): boolean =>
  a._tag === "Listing"
    ? b._tag === "Listing"
    : b._tag === "Suggestions" && a.suggestions === b.suggestions;

/**
 * The class of a `<mark>` around what matched what was typed, bold in ink
 * (see editor.css): the link suggestions' and the quick switcher's.
 */
export const MATCH_CLASS = "kushi-match";

/** Appends `text` from `start` up to `end` to `parent`, what matched in `<mark>`, bold. */
const appendMarked = (
  parent: HTMLElement,
  text: string,
  ranges: readonly MatchRange[],
  start = 0,
  end = text.length,
) => {
  for (const piece of markedPieces(text, ranges, start, end)) {
    if (!piece.matched) {
      parent.append(piece.text);
      continue;
    }
    const mark = document.createElement("mark");
    mark.className = MATCH_CLASS;
    mark.textContent = piece.text;
    parent.append(mark);
  }
};

const samePosition = (a: LinkQuery["start"], b: LinkQuery["start"] | undefined): boolean =>
  b !== undefined && a.line === b.line && a.column === b.column;

let lists = 0;

/**
 * Link suggestions (連結建議): while the caret follows `[[` or `![[`, a list
 * of the vault's files whose names match what is typed floats below the
 * `[[`, in `layer`, outside the editable `root`, so the note's text never
 * moves. ↑↓ move the choice, Enter or Tab picks it, Esc closes the list
 * until the caret leaves that link. While the list is open those keys are
 * its own, except during an IME composition, when every key is the IME's.
 *
 * `update` brings the list in line with the editor's state; the editor
 * calls it whenever it has shown a new selection or text.
 */
export const attachLinkSuggestions = (
  root: HTMLElement,
  layer: HTMLElement,
  host: LinkSuggestionsHost,
): { readonly update: () => void; readonly destroy: () => void } => {
  const listId = `${LINK_SUGGESTIONS_CLASS}-${(lists += 1)}`;
  const list = document.createElement("div");
  list.className = LINK_SUGGESTIONS_CLASS;
  list.id = listId;
  list.popover = "manual";
  list.role = "listbox";
  list.ariaLabel = "連結建議";
  layer.append(list);

  /** The search over the files as last listed, made once per listing. */
  let search: { readonly files: VaultFiles; readonly search: LinkSearch } | undefined;
  const searchOf = (files: VaultFiles): LinkSearch => {
    if (search?.files !== files) search = { files, search: createLinkSearch(files) };
    return search.search;
  };

  /** The link name the list is open for, what it shows, and which suggestion is chosen. */
  let open:
    | { readonly typed: LinkQuery; readonly shown: Shown; readonly chosen: number }
    | undefined;
  /** Where the name starts of the link whose list Esc closed. */
  let dismissed: LinkQuery["start"] | undefined;
  /** What the list's rows show now, so an update that changes nothing writes nothing. */
  let drawn: { readonly shown: Shown; readonly chosen: number } | undefined;
  /** Where the list was placed for: the link's `[[` in that note. */
  let placed:
    | { readonly start: LinkQuery["start"]; readonly note: EditorState["note"] }
    | undefined;

  const close = () => {
    open = undefined;
    drawn = undefined;
    placed = undefined;
    if (list.matches(":popover-open")) list.hidePopover();
    root.removeAttribute("aria-activedescendant");
    root.removeAttribute("aria-controls");
  };

  const optionId = (index: number) => `${listId}-${index}`;

  const statusRow = (text: string) => {
    const row = document.createElement("div");
    row.className = SUGGESTION_STATUS_CLASS;
    row.textContent = text;
    return row;
  };

  const optionRow = (suggestion: LinkSuggestion, index: number, chosen: boolean) => {
    const row = document.createElement("div");
    row.className = SUGGESTION_OPTION_CLASS;
    row.id = optionId(index);
    row.role = "option";
    row.ariaSelected = String(chosen);
    const name = document.createElement("span");
    name.className = SUGGESTION_NAME_CLASS;
    // A file other than a note shows its extension faint, as the file tree does.
    const { path } = suggestion.target;
    const [base, extension] = isNote(path)
      ? [suggestion.name.text, ""]
      : splitExtension(suggestion.name.text);
    const { text } = suggestion.name;
    appendMarked(name, text, suggestion.nameMatches, 0, base.length);
    if (extension !== "") {
      const ext = document.createElement("span");
      ext.className = SUGGESTION_EXTENSION_CLASS;
      appendMarked(ext, text, suggestion.nameMatches, base.length);
      name.append(ext);
    }
    row.append(name);
    // Files sharing a name are told apart by the folder each is in.
    const files = host.files.current();
    if (files !== undefined && sharesName(files, path)) {
      const folder = document.createElement("span");
      folder.className = SUGGESTION_FOLDER_CLASS;
      appendMarked(folder, folderOf(path) ?? "/", suggestion.folderMatches);
      row.append(folder);
    }
    // Pressing an option keeps the editor focused; releasing it picks the option.
    row.addEventListener("mousedown", (event) => event.preventDefault());
    row.addEventListener("click", () => pick(index));
    return row;
  };

  /** Marks the option at `index` chosen or not, in place. */
  const markChosen = (index: number, chosen: boolean) => {
    list.children.item(index)?.setAttribute("aria-selected", String(chosen));
  };

  /**
   * Shows what `open` holds. Rows are written only when what they show
   * changed, and the list is placed only when its rows or its `[[` may have
   * moved: each costs a layout, and the editor updates the list twice per
   * key (for the edit, then for the selectionchange that follows it).
   */
  const draw = () => {
    if (open === undefined) return;
    const { shown, chosen } = open;
    if (drawn !== undefined && sameShown(drawn.shown, shown)) {
      if (drawn.chosen !== chosen) {
        markChosen(drawn.chosen, false);
        markChosen(chosen, true);
        root.setAttribute("aria-activedescendant", optionId(chosen));
        drawn = { shown, chosen };
      }
    } else {
      redraw(shown, chosen);
      drawn = { shown, chosen };
      placed = undefined;
    }
    const note = host.state().note;
    if (
      placed === undefined ||
      placed.note !== note ||
      !samePosition(open.typed.start, placed.start)
    ) {
      place();
      placed = { start: open.typed.start, note };
    }
  };

  /** Writes every row anew and shows the list. */
  const redraw = (shown: Shown, chosen: number) => {
    if (shown._tag === "Listing") {
      list.replaceChildren(statusRow("正在列出檔案…"));
    } else if (shown.suggestions.length === 0) {
      list.replaceChildren(statusRow("沒有相符的檔案"));
    } else {
      list.replaceChildren(
        ...shown.suggestions.map((suggestion, index) =>
          optionRow(suggestion, index, index === chosen),
        ),
      );
    }
    root.setAttribute("aria-controls", listId);
    if (choosesIn(shown)) root.setAttribute("aria-activedescendant", optionId(chosen));
    else root.removeAttribute("aria-activedescendant");
    if (!list.matches(":popover-open")) list.showPopover();
  };

  /** Below the `[[`, or above it when there is no room below; never past the window's edges. */
  const place = () => {
    if (open === undefined) return;
    const { start } = open.typed;
    const anchor = characterBox(root, { line: start.line, column: start.column - 2 });
    // The character's box is its glyphs'; the row is taller by the line's leading.
    const lineElement = lineElementsOf(root)[start.line];
    const lineHeight =
      lineElement === undefined
        ? Number.NaN
        : Number.parseFloat(getComputedStyle(lineElement).lineHeight);
    const leading = Number.isNaN(lineHeight) ? 0 : Math.max(0, (lineHeight - anchor.height) / 2);
    const room = document.documentElement.clientWidth - list.offsetWidth;
    const below = anchor.bottom + leading;
    const fitsBelow = below + list.offsetHeight <= document.documentElement.clientHeight;
    // Above, the list's top margin would push it onto the row: leave as much room again.
    const margin = Number.parseFloat(getComputedStyle(list).marginTop) || 0;
    const above = anchor.top - leading - list.offsetHeight - 2 * margin;
    list.style.left = `${Math.max(0, Math.min(anchor.left, room))}px`;
    list.style.top = `${fitsBelow ? below : Math.max(0, above)}px`;
  };

  const shownFor = (typed: LinkQuery): Shown => {
    const files = host.files.current();
    return files === undefined
      ? { _tag: "Listing" }
      : { _tag: "Suggestions", suggestions: searchOf(files).search(typed.query) };
  };

  const update = () => {
    // While composing, the list stays as it was before the composition.
    if (host.composing()) return;
    const typed = document.activeElement === root ? linkQueryAt(host.state()) : undefined;
    if (typed === undefined) {
      if (document.activeElement === root) dismissed = undefined;
      close();
      return;
    }
    if (samePosition(typed.start, dismissed)) return;
    dismissed = undefined;
    const sameQuery =
      open !== undefined &&
      open.typed.query === typed.query &&
      samePosition(typed.start, open.typed.start);
    open = { typed, shown: shownFor(typed), chosen: sameQuery ? (open?.chosen ?? 0) : 0 };
    const count = open.shown._tag === "Suggestions" ? open.shown.suggestions.length : 0;
    if (open.chosen >= count) open = { ...open, chosen: 0 };
    draw();
  };

  const pick = (index: number) => {
    const files = host.files.current();
    const suggestion =
      open?.shown._tag === "Suggestions" ? open.shown.suggestions[index] : undefined;
    if (files === undefined || suggestion === undefined) return;
    close();
    host.complete(linkTextOf(files, suggestion.target.path));
  };

  const choose = (step: 1 | -1) => {
    if (open?.shown._tag !== "Suggestions") return;
    const count = open.shown.suggestions.length;
    if (count === 0) return;
    open = { ...open, chosen: (open.chosen + step + count) % count };
    draw();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (open === undefined || isCompositionEvent(event) || hasModifier(event)) return;
    const choosing = choosesIn(open.shown);
    const keys: Record<string, (() => void) | undefined> = {
      ArrowDown: choosing ? () => choose(1) : undefined,
      ArrowUp: choosing ? () => choose(-1) : undefined,
      Enter: choosing ? () => pick(open?.chosen ?? 0) : undefined,
      Tab: choosing ? () => pick(open?.chosen ?? 0) : undefined,
      Escape: () => {
        dismissed = open?.typed.start;
        close();
      },
    };
    const action = keys[event.key];
    if (action === undefined) return;
    // The key is the list's: no caret move, new line, indent or other handler.
    event.preventDefault();
    event.stopImmediatePropagation();
    action();
  };

  const onBlur = () => close();
  // Scrolling moves the `[[`: the list follows once per frame, however many scrollers moved.
  let following = false;
  const onScroll = () => {
    if (open === undefined || following) return;
    following = true;
    requestAnimationFrame(() => {
      following = false;
      place();
    });
  };
  const stopListening = host.files.onChange(update);
  root.addEventListener("keydown", onKeyDown);
  root.addEventListener("focus", update);
  root.addEventListener("blur", onBlur);
  document.addEventListener("scroll", onScroll, { capture: true, passive: true });

  return {
    update,
    destroy: () => {
      close();
      stopListening();
      root.removeEventListener("keydown", onKeyDown);
      root.removeEventListener("focus", update);
      root.removeEventListener("blur", onBlur);
      document.removeEventListener("scroll", onScroll, { capture: true });
      list.remove();
    },
  };
};
