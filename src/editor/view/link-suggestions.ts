import {
  createLinkSearch,
  type LinkSearch,
  type LinkSuggestion,
  linkTextOf,
  sharesName,
  type VaultFiles,
} from "../../core/links/index.ts";
import { isNote, splitExtension } from "../../core/vault/index.ts";
import { type EditorState, type LinkQuery, linkQueryAt } from "../core/index.ts";
import { characterBox, lineElementsOf } from "./dom-position.ts";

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

/** The floating list of link suggestions (LinkSuggest in docs/design-system.md, see editor.css). */
export const LINK_SUGGESTIONS_CLASS = "kushi-link-suggestions";

/** What the editor gives the link suggestions. */
export type LinkSuggestionsHost = {
  readonly files: LinkFiles;
  /** The editor's state as the model has it. */
  readonly state: () => EditorState;
  /** Whether an IME composition is in progress: the list then stays as it was. */
  readonly composing: () => boolean;
  /** Writes `linkText` in place of the link name being typed (the `CompleteLink` command). */
  readonly complete: (linkText: string) => void;
};

/** What the list shows while open. */
type Shown =
  | { readonly _tag: "Listing" }
  | { readonly _tag: "Suggestions"; readonly suggestions: readonly LinkSuggestion[] };

/** Whether a key press belongs to an IME composition (see docs/agents/editor-input.md). */
const isComposing = (event: KeyboardEvent): boolean => event.isComposing || event.keyCode === 229;

const hasModifier = (event: KeyboardEvent): boolean =>
  event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;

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

  const close = () => {
    open = undefined;
    if (list.matches(":popover-open")) list.hidePopover();
    root.removeAttribute("aria-activedescendant");
    root.removeAttribute("aria-controls");
  };

  const optionId = (index: number) => `${listId}-${index}`;

  const statusRow = (text: string) => {
    const row = document.createElement("div");
    row.className = `${LINK_SUGGESTIONS_CLASS}-status`;
    row.textContent = text;
    return row;
  };

  const optionRow = (suggestion: LinkSuggestion, index: number, chosen: boolean) => {
    const row = document.createElement("div");
    row.className = `${LINK_SUGGESTIONS_CLASS}-option`;
    row.id = optionId(index);
    row.role = "option";
    row.ariaSelected = String(chosen);
    const name = document.createElement("span");
    name.className = `${LINK_SUGGESTIONS_CLASS}-name`;
    // A file other than a note shows its extension faint, as the file tree does.
    const { path } = suggestion.target;
    const [base, extension] = isNote(path)
      ? [suggestion.name.text, ""]
      : splitExtension(suggestion.name.text);
    name.append(base);
    if (extension !== "") {
      const ext = document.createElement("span");
      ext.className = `${LINK_SUGGESTIONS_CLASS}-ext`;
      ext.textContent = extension;
      name.append(ext);
    }
    row.append(name);
    // Files sharing a name are told apart by the folder each is in.
    const files = host.files.current();
    if (files !== undefined && sharesName(files, path)) {
      const folder = document.createElement("span");
      folder.className = `${LINK_SUGGESTIONS_CLASS}-folder`;
      const slash = path.lastIndexOf("/");
      folder.textContent = slash === -1 ? "/" : path.slice(0, slash);
      row.append(folder);
    }
    // Pressing an option keeps the editor focused; releasing it picks the option.
    row.addEventListener("mousedown", (event) => event.preventDefault());
    row.addEventListener("click", () => pick(index));
    return row;
  };

  const draw = () => {
    if (open === undefined) return;
    const { shown, chosen } = open;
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
    const choosing = shown._tag === "Suggestions" && shown.suggestions.length > 0;
    root.setAttribute("aria-controls", listId);
    if (choosing) root.setAttribute("aria-activedescendant", optionId(chosen));
    else root.removeAttribute("aria-activedescendant");
    if (!list.matches(":popover-open")) list.showPopover();
    place();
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
    if (open === undefined || isComposing(event) || hasModifier(event)) return;
    const choosing = open.shown._tag === "Suggestions" && open.shown.suggestions.length > 0;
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
  const onScroll = () => place();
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
