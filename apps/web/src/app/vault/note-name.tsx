import {
  type RefObject,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  checkEntryName,
  childPath,
  folderOf,
  nameOf,
  type NotePath,
  type VaultEntry,
  withoutNoteExtension,
} from "@kushi/core/core/vault/index.ts";
import { isCompositionEvent } from "../../editor/view/index.ts";
import { match } from "@kushi/core/lib/result/index.ts";
import { useNotices } from "../notice/notices.ts";
import { useComingBack } from "./coming-back.ts";
import { useMoveEntry } from "./moving.ts";
import { OFFLINE_RENAME, useMovingWaits } from "./remote-status.ts";
import { problemText } from "./rename-box.tsx";
import { useSaving } from "./saving-context.ts";
import { useVaultListing } from "./vault-listing.ts";

/** What the note's editor and the app can ask of the note name. */
export type NoteNameHandle = {
  /**
   * Focuses the note name, the caret at its end: ↑ from the note's first
   * row. Returns whether it took the focus: offline on a remote vault it
   * cannot be edited, and does not.
   */
  readonly focusAtEnd: () => boolean;
};

/** The entries of `folder` (the root when undefined) in `tree`, as last listed. */
const entriesIn = (
  tree: readonly VaultEntry[],
  folder: NotePath | undefined,
): readonly VaultEntry[] => {
  if (folder === undefined) return tree;
  for (const entry of tree) {
    if (entry.kind !== "folder") continue;
    if (entry.path === folder) return entry.children;
    if (folder.startsWith(`${entry.path}/`)) return entriesIn(entry.children, folder);
  }
  return [];
};

/** Puts the selection in `element`: all of its text, or a caret at its end. */
const selectIn = (element: HTMLElement, all: boolean) => {
  const range = document.createRange();
  range.selectNodeContents(element);
  if (!all) range.collapse(false);
  const selection = getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
};

/**
 * The note name (GLOSSARY: 筆記名稱) at the top of the text column: the
 * note's file name without `.md`. It is not part of the note's text, so it
 * is never written to the file and undo does not reach it.
 *
 * Changing it renames the note, the way the file tree's 改名 does (links
 * rewritten, ADR 0009). Enter or leaving it renames; Enter, ↓ and Esc then
 * put the caret at the start of the note's text, Esc leaving the name as it
 * was. A name it cannot take is said under it as it is typed; Enter then
 * does nothing, and leaving it leaves the name as it was. A name found taken
 * only by the move (made outside Kushi since the vault was listed) is said
 * the same way; a note found gone says so as coming back to Kushi does.
 * Offline on a remote vault it cannot be changed (ADR 0011).
 */
export const NoteName = (props: {
  readonly path: NotePath;
  readonly ref?: RefObject<NoteNameHandle | null>;
}) => {
  const { path } = props;
  const name = withoutNoteExtension(nameOf(path));
  const field = useRef<HTMLSpanElement>(null);
  const messageId = useId();
  const listing = useVaultListing();
  const tree = useSyncExternalStore(listing.subscribe, listing.tree);
  const moveEntry = useMoveEntry();
  const movingWaits = useMovingWaits();
  const notices = useNotices();
  const comingBack = useComingBack();
  const { openNotes } = useSaving();
  const [typed, setTyped] = useState(name);
  /** A rename is under way: what ends it decides what the name shows. */
  const renaming = useRef(false);

  const others = entriesIn(tree ?? [], folderOf(path))
    .filter((entry) => entry.path !== path)
    .map((entry) => entry.name);
  /** What is wrong with `wanted` as the note's new name, if anything; undefined when unchanged. */
  const checkName = (wanted: string) =>
    wanted === name
      ? undefined
      : // A blank name is said as one, not as a name starting with the extension's dot.
        checkEntryName(wanted.trim() === "" ? wanted : `${wanted}.md`, others);
  const checked = checkName(typed);
  const problem = checked?._tag === "Err" ? checked.error : undefined;

  // The text is the browser's to edit: React never redraws it.
  useLayoutEffect(() => {
    if (field.current !== null) field.current.textContent = name;
  }, [name]);

  useImperativeHandle(
    props.ref,
    () => ({
      focusAtEnd: () => {
        if (field.current === null || movingWaits) return false;
        field.current.focus();
        selectIn(field.current, false);
        return true;
      },
    }),
    [movingWaits],
  );

  // A note just created opens with its name to be typed (`OpenNotes.editNameOnceOpen`).
  useEffect(() => {
    if (field.current === null || !openNotes.takeNameToEdit(path)) return;
    field.current.focus();
    selectIn(field.current, true);
  }, [openNotes, path]);

  const sayMovingWaits = () =>
    notices.show({ key: "offline-rename", tone: "info", text: `${OFFLINE_RENAME}。` });

  /** Back to the name as it is. */
  const revert = () => {
    if (field.current !== null) field.current.textContent = name;
    setTyped(name);
  };

  const toText = () => openNotes.get(path)?.focusAtStart();

  /** Ends editing the name: by Enter (or ↓), or by leaving it. */
  const end = (by: "enter" | "leaving") => {
    if (renaming.current) return;
    // What the name holds now: a blur right after a key may come before React has it.
    const now = field.current?.textContent ?? name;
    // Emptied, it goes back to the name; only spaces is a name it cannot take.
    if (now === name || now === "") {
      revert();
      if (by === "enter") toText();
      return;
    }
    if (checkName(now)?._tag === "Err") {
      if (by === "leaving") revert();
      return;
    }
    renaming.current = true;
    const to = childPath(folderOf(path), `${now}.md`);
    // The note opens again at its new path; the caret goes to its start there.
    if (by === "enter") openNotes.focusOnceOpen(to);
    void moveEntry(path, to, undefined, (error) => {
      renaming.current = false;
      return match(error, {
        // Taken outside Kushi: the listing has it now, so the name says so.
        AlreadyExists: () => {
          if (by === "leaving") revert();
          return true;
        },
        // Gone outside Kushi: said as coming back says it, with 存回原處.
        FileNotFound: () => {
          revert();
          void comingBack.run();
          return true;
        },
        ChangedOutside: () => {
          revert();
          return false;
        },
        VaultAccessFailed: () => {
          revert();
          return false;
        },
      });
    });
  };

  return (
    <header className="note-name-column">
      <h1 className="note-name">
        <span
          ref={field}
          className="note-name-field"
          role="textbox"
          aria-label="筆記名稱"
          aria-invalid={problem !== undefined}
          aria-describedby={problem === undefined ? undefined : messageId}
          contentEditable={movingWaits ? false : "plaintext-only"}
          suppressContentEditableWarning
          spellCheck={false}
          translate="no"
          onClick={() => {
            if (movingWaits) sayMovingWaits();
          }}
          onInput={(event) => setTyped(event.currentTarget.textContent)}
          onKeyDown={(event) => {
            // An input method's Enter picks a candidate; it does not rename.
            if (isCompositionEvent(event.nativeEvent)) return;
            if (event.key === "Enter" || (event.key === "ArrowDown" && !event.shiftKey)) {
              event.preventDefault();
              end("enter");
            } else if (event.key === "Escape") {
              event.preventDefault();
              revert();
              toText();
            }
          }}
          onPaste={(event) => {
            // One line: a pasted line break would be a name with one in it.
            event.preventDefault();
            const text = event.clipboardData.getData("text/plain").replaceAll(/\s*\n\s*/g, " ");
            document.execCommand("insertText", false, text);
          }}
          onBlur={() => end("leaving")}
        />
      </h1>
      {problem !== undefined && (
        <p id={messageId} className="note-name-problem">
          {problemText(problem)}
        </p>
      )}
    </header>
  );
};
