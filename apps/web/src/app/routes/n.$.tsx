import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import {
  type InvalidNotePath,
  isNote,
  nameOf,
  type NoteFile,
  type NotePath,
  type NoteTooLarge,
  parseNotePath,
  sameVersion,
  type Vault,
  withoutNoteExtension,
  type FileVersion,
} from "@kushi/core/core/vault/index.ts";
import {
  type AutosaveGroup,
  type Clock,
  createAutosave,
  openForEditing,
  restoreNote,
  type SavedNote,
  type SaveError,
  saveNote,
} from "@kushi/core/core/saving/index.ts";
import { caret, type NoteText, type Position } from "@kushi/core/editor/core/index.ts";
import {
  type EditorOptions,
  type EditorView,
  type LinkFiles,
  mountEditor,
} from "../../editor/view/index.ts";
import {
  type AsyncResult,
  err,
  gen,
  match,
  ok,
  type Result,
  unreachable,
} from "@kushi/core/lib/result/index.ts";
import { type Notices, useNotices } from "../notice/notices.ts";
import { type ComingBackCheck, useComingBack } from "../vault/coming-back.ts";
import type { OpenNote, OpenNotes, Unwritten } from "../vault/open-notes.ts";
import { NoteName, type NoteNameHandle } from "../vault/note-name.tsx";
import { afterPaint } from "../vault/after-paint.ts";
import { createLinkOpener } from "../vault/link-opener.ts";
import { type Moves, useMoves } from "../vault/moves.ts";
import { useRecentNotes } from "../vault/recent-notes.ts";
import { useSaving } from "../vault/saving-context.ts";
import { useVaultListing } from "../vault/vault-listing.ts";
import { useVault } from "../vault/vault-context.ts";
import { useRemoteStatus } from "../vault/remote-status.ts";
import { useHeadingFocus } from "../shell/page-focus.ts";
import { inPhoneLayout } from "../shell/phone-layout.ts";
import { reasonLabel } from "../shell/sync-state.ts";
import { typingArea } from "../shell/typing-area.ts";
import { sizeLabel, type UnsyncedFile } from "@kushi/core/sync/index.ts";
import {
  failureOf,
  fileAt,
  type Operation,
  type Recorder,
} from "@kushi/core/sync/diagnostics/index.ts";
import { remoteOf, vaultIn } from "../../adapters/remote-vault.ts";
import { recordingSave, sizeFor, useRecorder } from "../vault/recording.ts";

type DevEditorModule = typeof import("../dev-editor.ts");

/**
 * The tools dev builds give agents and developers (dev-editor.ts), loaded
 * on the side; production builds neither load nor bundle them, which
 * `scripts/verify-dist.ts` checks.
 */
const devEditorModule: Promise<DevEditorModule> | undefined = import.meta.env.DEV
  ? import("../dev-editor.ts")
  : undefined;
/** The dev tools once loaded: an input handled before then goes unchecked. */
let devEditor: DevEditorModule | undefined;
void devEditorModule?.then((loaded) => {
  devEditor = loaded;
});

/** Dev builds check the editor's screen against its model after each input and log what disagrees. */
const devEditorOptions: Pick<EditorOptions, "checkAfterInput"> = import.meta.env.DEV
  ? { checkAfterInput: (view, lines) => devEditor?.checkAfterInput(view, lines) }
  : {};

/**
 * Gives agents `view` as `kushiDevEditor` in dev builds, once the dev tools
 * are loaded; returns a function that takes it back, in that order.
 */
const showInDev = (view: EditorView): (() => void) => {
  if (devEditorModule === undefined) return () => undefined;
  const shown = devEditorModule.then((loaded) => loaded.showToAgents(view));
  return () => void shown.then((hide) => hide());
};

/** A note's name as notices say it: its file name without `.md`. */
const shownName = (path: NotePath): string => withoutNoteExtension(nameOf(path));

/** What a note's saving uses of the open vault besides the vault itself. */
type VaultServices = {
  readonly autosaves: AutosaveGroup;
  readonly clock: Clock;
  readonly notices: Notices;
  /** Lists the vault again, for the note list, the file tree and the link suggestions alike. */
  readonly relistVault: () => void;
  /** The note at `path` was written as `version`, at `modifiedAt` when the vault said, or now: the note list has it first. */
  readonly noteWritten: (
    path: NotePath,
    version: FileVersion,
    modifiedAt: number | undefined,
  ) => void;
  /** The vault's files as last listed, for the editor's link suggestions. */
  readonly linkFiles: LinkFiles;
  /** Adds the note's check for when the person comes back to Kushi; returns a function that removes it. */
  readonly checkOnComingBack: (check: ComingBackCheck) => () => void;
  /** Leaves the open note for the main area's 「從左邊選一篇筆記。」. */
  readonly leave: () => void;
  /** Opens the note at `path`. */
  readonly open: (path: NotePath) => void;
  /** The notes open in an editor, and the changes kept for notes closed before they were written. */
  readonly openNotes: Pick<OpenNotes, "keepUnwritten" | "forgetUnwritten" | "takeUnwritten">;
  /** Adds the note's editor at `path` for edits from outside it; returns a function that removes it. */
  readonly addOpenNote: (path: NotePath, note: OpenNote) => () => void;
  /** Focuses the note name above the editor: ↑ on the note's first row. Returns whether it did. */
  readonly focusNoteName: () => boolean;
  /** Where each save is recorded (診斷紀錄). */
  readonly recorder: Recorder;
};

const saveFailedKey = (path: NotePath) => `save-failed:${path}`;

/** Says the note was not written, until a later try (`retry`, 再試一次) writes it. */
const showSaveFailed = (notices: Notices, path: NotePath, retry: () => void) =>
  notices.show({
    key: saveFailedKey(path),
    tone: "danger",
    text: `「${shownName(path)}」沒有存進去。`,
    actions: [{ label: "再試一次", run: retry }],
  });

/**
 * Says the note is over the vault's size limit and was not written; the
 * next change that takes it under the limit writes it. There is no 再試一次:
 * trying again would fail the same way. Its name opens it (`open`), closed
 * too, so the changes can be cut down.
 */
const showTooLarge = (notices: Notices, path: NotePath, limit: number, open: () => void) =>
  notices.show({
    key: saveFailedKey(path),
    tone: "danger",
    note: { label: shownName(path), run: open },
    text: `超過 ${sizeLabel(limit)} 的上限，沒有存進去。刪掉一些內容就會再存。`,
  });

const goneKey = (path: NotePath) => `gone:${path}`;

/**
 * Says the note is no longer at its path, and asks whether to put it back
 * there (存回原處) or let the changes go (關閉). With no changes to keep
 * there is only 關閉: the file was most likely renamed or moved, and
 * putting it back would leave the note twice.
 */
const showGone = (
  notices: Notices,
  path: NotePath,
  choices: { readonly putBack: (() => void) | undefined; readonly drop: () => void },
) =>
  notices.show({
    key: goneKey(path),
    tone: "warn",
    text: `「${shownName(path)}」已經不在原來的位置，可能被刪除或移動了。`,
    actions: [
      ...(choices.putBack === undefined ? [] : [{ label: "存回原處", run: choices.putBack }]),
      { label: "關閉", run: choices.drop },
    ],
  });

/**
 * Where a note's file stands for its saving: `there`; `gone` (deleted or
 * moved outside Kushi), waiting for the person to choose; `puttingBack`,
 * chosen 存回原處; or `dropped`, chosen 關閉, so nothing is written again.
 */
type Whereabouts = "there" | "gone" | "puttingBack" | "dropped";

/** The caret at `position`, or as near it as `note` has: on its line, or its last. */
const caretNear = (note: NoteText, position: Position) => {
  const line = Math.min(position.line, note.lines.length - 1);
  const column = Math.min(position.column, note.lines[line]?.text.length ?? 0);
  return caret(line, column);
};

/** Says the note now has the outside version and where the editor's text went. */
const showKeptBoth = (notices: Notices, path: NotePath, copy: NotePath) =>
  notices.show({
    key: `kept-both:${path}`,
    tone: "info",
    text:
      `「${shownName(path)}」在別的地方被改過，已載入新的版本。` +
      `這裡的修改另存成「${shownName(copy)}」。`,
  });

/**
 * Writes into the conflict copy `copy` what `textNow` gives, again and again
 * until no text comes in during a write, so whoever swaps the editor right
 * after loses nothing typed. Resolves to the copy as last written.
 */
const catchUpCopy = async (
  vault: Vault,
  copy: SavedNote,
  textNow: () => string,
  { clock, recorder }: Pick<VaultServices, "clock" | "recorder">,
): AsyncResult<SavedNote, SaveError> => {
  const save = recordingSave(recorder, saveNote);
  let inCopy = copy;
  while (textNow() !== inCopy.text) {
    const updated = await save(vault, inCopy, textNow(), clock.now());
    if (updated._tag === "Err") return updated;
    // The copy changed outside too: what was typed is in a copy of it now.
    inCopy = match(updated.value, {
      Saved: ({ saved }) => saved,
      KeptBoth: ({ copy: next }) => next,
    });
  }
  return ok(inCopy);
};

/**
 * Mounts the editor on `file` inside `host` and saves what is typed back to
 * it: about a second after typing stops, and at once when the editor goes
 * (another note opens). Returns a function that does the latter.
 *
 * A file changed outside Kushi gets the editor's text saved as a conflict
 * copy, and the editor shows the outside version. A write that fails leaves
 * the change in the editor and a notice up until a later try (the next
 * change, 再試一次) writes it, even once the note is closed. A file deleted
 * or moved outside Kushi is not written again until the person chooses:
 * put it back where it was (存回原處), or let the changes go (關閉).
 *
 * Coming back to Kushi reads the file again: a new version replaces the
 * editor's text when it has no changes not yet written (with changes, the
 * next save keeps both), and a file that is gone says so at once.
 */
const editAndSave = (
  host: HTMLElement,
  { vault, path: openedAt, file }: { vault: Vault; path: NotePath; file: NoteFile },
  {
    autosaves,
    clock,
    notices,
    relistVault,
    noteWritten,
    linkFiles,
    checkOnComingBack,
    leave,
    open,
    openNotes,
    addOpenNote,
    focusNoteName,
    recorder,
  }: VaultServices,
): (() => void) => {
  /** Where the note's file is: where it was opened, until Kushi moves it (`OpenNote.movedTo`). */
  let path = openedAt;
  const opened = openForEditing(path, file);
  const links = createLinkOpener({
    files: linkFiles,
    writer: () => path,
    open: (to) => void openAfterComposing(to),
    notices,
  });
  // The editor reads the images the note embeds from the vault, by path.
  const editorOptions = {
    linkFiles,
    images: { files: linkFiles, notePath: path, read: vault.readBytes },
    onUpFromTop: focusNoteName,
    onOpenLink: links.open,
    typingArea,
    ...devEditorOptions,
  };
  // Changes the note was closed with, over the size limit: the editor starts from them and writes them.
  const handed = openNotes.takeUnwritten(path);
  handed?.release();
  let view = mountEditor(host, handed?.text ?? opened.text, editorOptions);
  let hideInDev = showInDev(view);
  let saved = handed?.saved ?? opened.saved;
  /**
   * The text a move's link rewrites made of the note with nothing else not
   * yet written: saving it is no modification (修改) for the app to note.
   */
  let relinked: string | undefined;
  /** Whether the changes are over the size limit, as far as is known: the last write said so. */
  let overLimit = handed !== undefined;
  /** The changes kept for the next editor on the note, once closed over the limit. */
  let kept: Unwritten | undefined;
  let whereabouts: Whereabouts = "there";
  /** Writes wait while the file moves (`OpenNote.hold`). */
  let holding = false;
  /** The editor's text when it went; until then the editor has it. */
  let closedWith: string | undefined;
  const textNow = () => closedWith ?? view.text();

  /**
   * Opens the note at `to`. Opening a link leaves the focus in the editor, so
   * a composition may still be in progress; its text is only in the editor's
   * once it ends, which losing the focus makes it do.
   */
  const openAfterComposing = async (to: NotePath) => {
    if (view.composing()) {
      view.element.blur();
      await view.settled();
    }
    if (closedWith === undefined) open(to);
  };

  /** Shows `text` in a new editor in place of the old one, keeping focus there and the caret's line. */
  const showInstead = (text: string) => {
    const focused = view.element.contains(document.activeElement);
    const { focus } = view.state().selection;
    unsubscribe();
    hideInDev();
    view.destroy();
    view = mountEditor(host, text, editorOptions);
    hideInDev = showInDev(view);
    unsubscribe = view.onTextChange(autosave.changed);
    if (!focused) return;
    view.focus();
    view.select(caretNear(view.state().note, focus));
  };

  const failed = () => {
    showSaveFailed(notices, path, () => void tracked.flush());
    return false;
  };

  /** Closed over the limit, the changes wait for the note to open again, to be cut down there. */
  const keepForNextEditor = () => {
    if (closedWith === undefined || kept !== undefined || !overLimit) return;
    if (whereabouts !== "there") return;
    kept = { text: closedWith, saved, release: () => tracked.drop() };
    openNotes.keepUnwritten(path, kept);
  };

  /** Over the vault's size limit: tried again with the next change. */
  const tooLarge = ({ limit }: NoteTooLarge) => {
    overLimit = true;
    // Closed before a write was tried, the last one says so.
    keepForNextEditor();
    showTooLarge(notices, path, limit, () => open(path));
    return false;
  };

  /** Whether the notice that the file is gone offers 存回原處. */
  let offersPutBack = false;

  /** Says the file is gone; 存回原處 only when there are changes to put back. */
  const sayGone = (withChanges: boolean) => {
    offersPutBack = withChanges;
    showGone(notices, path, {
      putBack: offersPutBack
        ? () => {
            notices.dismiss(goneKey(path));
            whereabouts = "puttingBack";
            void tracked.flush();
          }
        : undefined,
      drop: () => {
        notices.dismiss(goneKey(path));
        whereabouts = "dropped";
        tracked.drop();
        if (closedWith === undefined) leave();
      },
    });
  };

  /** The file is not at its path any more: wait for the person to choose. */
  const gone = (withChanges: boolean) => {
    whereabouts = "gone";
    notices.dismiss(saveFailedKey(path));
    sayGone(withChanges);
    return false;
  };

  /**
   * Coming back to Kushi: reads the file again and decides on what is true
   * once the read is done, not before, as a save may have ended meanwhile.
   */
  const checkFile = async () => {
    if (whereabouts !== "there") return;
    const read = await vault.readNote(path);
    if (whereabouts !== "there" || closedWith !== undefined) return;
    match(read, {
      Ok: ({ value }) => {
        if (sameVersion(value.version, saved.version)) return;
        const now = openForEditing(path, value);
        // Most likely what Kushi itself just wrote: nothing to show.
        if (now.text === view.text()) {
          saved = now.saved;
          return;
        }
        // The next save finds the change and keeps both.
        if (autosave.pending()) return;
        saved = now.saved;
        showInstead(now.text);
      },
      Err: ({ error }) =>
        match(error, {
          FileNotFound: () => void gone(autosave.pending()),
          // Not readable now: the next save or coming back tries again.
          NotUtf8: () => undefined,
          VaultAccessFailed: () => undefined,
        }),
    });
  };

  /** Both versions are kept: show the outside one, and say where Kushi's went. */
  const keptBoth = async (outside: SavedNote, copy: SavedNote): Promise<boolean> =>
    match(await catchUpCopy(vault, copy, textNow, { clock, recorder }), {
      Ok: ({ value: inCopy }) => {
        saved = outside;
        if (closedWith === undefined) showInstead(outside.text);
        else closedWith = outside.text;
        relistVault();
        showKeptBoth(notices, path, inCopy.path);
        return true;
      },
      Err: failed,
    });

  /** Writes the editor's text to the file, or puts the file back (存回原處). */
  const write = async (puttingBack: boolean): Promise<boolean> => {
    const save = recordingSave(recorder, puttingBack ? restoreNote : saveNote, puttingBack);
    return match(await save(vault, saved, textNow(), clock.now()), {
      Ok: ({ value }) => {
        notices.dismiss(saveFailedKey(path));
        overLimit = false;
        if (kept !== undefined) openNotes.forgetUnwritten(path, kept);
        if (puttingBack) {
          whereabouts = "there";
          relistVault();
        }
        return match(value, {
          Saved: ({ saved: now, modifiedAt }) => {
            // The same when there was nothing to write.
            if (now !== saved) {
              // Whether rewritten links alone change the modification time is the vault's to say.
              if (now.text === relinked) relistVault();
              else noteWritten(path, now.version, modifiedAt);
              relinked = undefined;
            }
            saved = now;
            return true;
          },
          KeptBoth: ({ saved: outside, copy }) => keptBoth(outside, copy),
        });
      },
      Err: ({ error }) =>
        match(error, {
          FileNotFound: () => {
            relistVault();
            return gone(true);
          },
          NoteTooLarge: tooLarge,
          VaultAccessFailed: failed,
        }),
    });
  };

  const autosave = createAutosave({
    clock,
    write: async (): Promise<boolean> => {
      // Still pending: written once the move is over, at the path it moved to.
      if (holding) return false;
      switch (whereabouts) {
        case "there":
          return write(false);
        case "puttingBack":
          return write(true);
        // Not written until the person chooses; with changes now, 存回原處 is a choice.
        case "gone":
          if (!offersPutBack) sayGone(true);
          return false;
        // Nothing left to write: the changes were let go.
        case "dropped":
          return true;
        default:
          return unreachable(whereabouts);
      }
    },
  });
  const tracked = autosaves.track(autosave);
  let unsubscribe = view.onTextChange(autosave.changed);
  if (handed !== undefined) {
    autosave.changed();
    void tracked.flush();
  }
  const stopChecking = checkOnComingBack(checkFile);
  // Through the editor, an edit from outside is saved like typing, with what is not yet written.
  const thisNote: OpenNote = {
    text: () => view.text(),
    rewriteLinks: (replacementsFor) => {
      const onlyRelinks = view.text() === (relinked ?? saved.text);
      view.replace(replacementsFor);
      if (onlyRelinks) relinked = view.text();
    },
    hold: async () => {
      holding = true;
      await tracked.flush();
      return () => {
        holding = false;
        void tracked.flush();
      };
    },
    movedTo: (to) => {
      removeOpenNote();
      path = to;
      // A move keeps the file's content and version: the next save writes there as usual.
      saved = { ...saved, path: to };
      removeOpenNote = addOpenNote(to, thisNote);
    },
    pending: autosave.pending,
    deleted: () => {
      whereabouts = "dropped";
      tracked.drop();
      // Until another page takes its place, it takes no more text: that would be lost.
      host.inert = true;
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && host.contains(focused)) focused.blur();
      notices.dismiss(goneKey(path));
      notices.dismiss(saveFailedKey(path));
    },
    focusAtStart: () => {
      view.focus();
      view.select(caret(0, 0));
    },
  };
  let removeOpenNote = addOpenNote(path, thisNote);

  return () => {
    removeOpenNote();
    stopChecking();
    links.close();
    unsubscribe();
    hideInDev();
    closedWith = view.text();
    view.destroy();
    keepForNextEditor();
    void tracked.close();
  };
};

/** The editor on a note, saving as it is edited; another note needs a new key. */
const NoteEditor = (props: {
  readonly path: NotePath;
  readonly file: NoteFile;
  /** Called once the note can be typed in. */
  readonly onShown: () => void;
}) => {
  const host = useRef<HTMLDivElement>(null);
  const name = useRef<NoteNameHandle>(null);
  const vault = useVault();
  const { autosaves, clock, openNotes } = useSaving();
  const notices = useNotices();
  const listing = useVaultListing();
  const comingBack = useComingBack();
  const router = useRouter();
  const recorder = useRecorder();
  const { path, file, onShown } = props;
  useEffect(() => {
    if (host.current === null) return undefined;
    const close = editAndSave(
      host.current,
      { vault, path, file },
      {
        autosaves,
        clock,
        notices,
        relistVault: () => void listing.list(),
        noteWritten: (at, version, modifiedAt = clock.now().getTime()) =>
          listing.written(at, modifiedAt, version),
        linkFiles: { current: listing.files, onChange: listing.subscribe },
        checkOnComingBack: comingBack.checkNote,
        leave: () => void router.navigate({ to: "/" }),
        open: (at) => void router.navigate({ to: "/n/$", params: { _splat: at } }),
        openNotes,
        addOpenNote: openNotes.add,
        focusNoteName: () => name.current?.focusAtEnd() ?? false,
        recorder,
      },
    );
    onShown();
    return close;
  }, [
    vault,
    path,
    file,
    autosaves,
    clock,
    openNotes,
    notices,
    listing,
    comingBack,
    router,
    recorder,
    onShown,
  ]);
  return (
    <>
      <NoteName ref={name} path={path} />
      <div ref={host} className="note-text-host" />
    </>
  );
};

class NotANote {
  readonly _tag = "NotANote";
}

/** The note an address names: a valid path to a Markdown file. */
const noteToOpen = (raw: string): Result<NotePath, InvalidNotePath | NotANote> =>
  match(parseNotePath(raw), {
    Ok: ({ value: path }): Result<NotePath, InvalidNotePath | NotANote> =>
      isNote(path) ? ok(path) : err(new NotANote()),
    Err: ({ error }) => err(error),
  });

/**
 * Reads the note the address names, once the notes being left are written,
 * so it reads what was just typed in them. In the phone layout, where
 * folders are moved from pages of their own and back leads to the notes
 * before them, a note no longer there that Kushi moved is read where it is
 * now (`moved`); a computer says it is not there.
 */
const openNote = (
  vault: Vault,
  autosaves: AutosaveGroup,
  moves: Moves,
  raw: string,
  operation: Operation<"NoteOpened">,
) =>
  gen(async function* () {
    const path = yield* noteToOpen(raw);
    operation.step("save");
    await autosaves.flush();
    operation.step("read");
    const reading = vaultIn(vault, operation.id);
    const read = await reading.readNote(path);
    if (read._tag === "Err" && read.error._tag === "FileNotFound" && inPhoneLayout()) {
      for (const place of moves.placesOf(path)) {
        const there = await reading.readNote(place);
        if (there._tag === "Ok") return { path: place, file: there.value, moved: true };
      }
    }
    return { path, file: yield* read, moved: false };
  });

type Loaded =
  | { readonly _tag: "Loading" }
  | {
      readonly _tag: "Opened";
      readonly path: NotePath;
      readonly file: NoteFile;
      readonly onShown: () => void;
    }
  | { readonly _tag: "NotFound" }
  | { readonly _tag: "Unreadable" };

/**
 * A file the sync to the folder on this computer left out for being too
 * large, opened: it is only in that folder, and other devices do not see it.
 */
const OnlyOnThisComputer = (props: { readonly file: UnsyncedFile; readonly folder: string }) => {
  const heading = useHeadingFocus<HTMLHeadingElement>();
  return (
    <div className="main-hint main-hint-file">
      <h1 ref={heading} className="main-hint-name">
        {props.file.path.split("/").at(-1)}
      </h1>
      <p>
        {reasonLabel(props.file.reason)}，沒有同步到伺服器。
        <br />
        只在這台電腦上的「{props.folder}」目錄裡，別的裝置看不到。
      </p>
    </div>
  );
};

/** What the page says in the note's place when it cannot be opened: the page's heading. */
const NoNote = (props: { readonly children: string }) => {
  const heading = useHeadingFocus<HTMLHeadingElement>();
  return (
    <div className="main-hint">
      <h1 ref={heading}>{props.children}</h1>
    </div>
  );
};

/** The note at `/n/<note path>` (ADR 0004), in the editor. */
const NotePage = () => {
  const vault = useVault();
  const { autosaves } = useSaving();
  const recentNotes = useRecentNotes();
  const moves = useMoves();
  const router = useRouter();
  const remote = useRemoteStatus(vault);
  const recorder = useRecorder();
  const { startup } = Route.useRouteContext();
  const { _splat: raw = "" } = Route.useParams();
  const [loaded, setLoaded] = useState<{ readonly raw: string; readonly state: Loaded }>({
    raw,
    state: { _tag: "Loading" },
  });

  useEffect(() => {
    let live = true;
    startup.noteOpening(raw);
    const status = remoteOf(vault);
    const operation = recorder.start("NoteOpened");
    /** Set once the note can be typed in: tells it was opened without waiting for the screen. */
    let painted: (() => void) | undefined;
    const named = noteToOpen(raw);
    /** Where the note is, for what is recorded; nothing when the address names none. */
    const at = named._tag === "Ok" ? { path: fileAt(named.value) } : {};
    void openNote(vault, autosaves, moves, raw, operation).then((read) => {
      if (!live) return;
      if (read._tag === "Err") {
        operation.end({ outcome: "failed", ...at, ...failureOf(read.error) });
        startup.noteShown(false);
      }
      if (read._tag === "Ok" && read.value.moved) {
        operation.end({ outcome: "moved", ...at });
        // Its own address opens it.
        void router.navigate({
          to: "/n/$",
          params: { _splat: read.value.path },
          replace: true,
        });
        return;
      }
      operation.step("render");
      const state = match(read, {
        Ok: ({ value: { path, file } }): Loaded => ({
          _tag: "Opened",
          path,
          file,
          onShown: () => {
            painted ??= afterPaint(() =>
              operation.end({
                outcome: "opened",
                path: fileAt(path, sizeFor(operation, file.text)),
                from: status === undefined ? "folder" : status.noteFrom?.(file),
              }),
            );
            startup.noteShown(true);
          },
        }),
        Err: ({ error }): Loaded =>
          match(error, {
            InvalidNotePath: () => ({ _tag: "NotFound" }),
            NotANote: () => ({ _tag: "NotFound" }),
            FileNotFound: () => ({ _tag: "NotFound" }),
            NotUtf8: () => ({ _tag: "Unreadable" }),
            VaultAccessFailed: () => ({ _tag: "Unreadable" }),
          }),
      });
      // However it was opened (the tree, a link, the quick switcher, the app loaded again).
      if (state._tag === "Opened") recentNotes.opened(state.path);
      setLoaded({ raw, state });
    });
    return () => {
      live = false;
      painted?.();
      // Only when it was not there yet: an operation ends once.
      operation.end({ outcome: "left", ...at });
    };
  }, [vault, autosaves, moves, router, recentNotes, raw, recorder, startup]);

  // Until this path is read, show nothing rather than the previous note.
  const state = loaded.raw === raw ? loaded.state : { _tag: "Loading" as const };
  switch (state._tag) {
    case "Loading":
      return null;
    case "Opened":
      return <NoteEditor key={raw} path={state.path} file={state.file} onShown={state.onShown} />;
    case "NotFound": {
      const tooLarge = remote?.unsynced?.find(
        (file) => file.path === raw && file.reason._tag === "TooLarge",
      );
      if (tooLarge !== undefined && remote?.localFolder !== undefined) {
        return <OnlyOnThisComputer file={tooLarge} folder={remote.localFolder} />;
      }
      return <NoNote key={raw}>找不到筆記</NoNote>;
    }
    case "Unreadable":
      return <NoNote key={raw}>打不開這篇筆記。</NoNote>;
    default:
      return unreachable(state);
  }
};

export const Route = createFileRoute("/n/$")({ component: NotePage });
