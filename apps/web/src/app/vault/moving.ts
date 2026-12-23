/**
 * Moving files in the open vault from inside Kushi (改名 is a move within
 * the same folder): the flow the file tree runs, so the moves Kushi makes
 * all go the same way. Moves found outside Kushi are never taken for
 * renames here; they show as a file gone and one added.
 */
import { useParams, useRouter } from "@tanstack/react-router";
import { vaultFilesOf } from "@kushi/core/core/links/index.ts";
import {
  folderAt,
  folderOf,
  isWithin,
  type CreateFolderError,
  type MoveError,
  moveFolder,
  moveOneFile,
  nameOf,
  type NotePath,
  parseNotePath,
  type PartlyMoved,
  planFolderMove,
  type Vault,
  type VaultFolder,
  withoutNoteExtension,
} from "@kushi/core/core/vault/index.ts";
import { match, unreachable } from "@kushi/core/lib/result/index.ts";
import { failureOf, fileAt, folderAt as folderPath } from "@kushi/core/sync/diagnostics/index.ts";
import { CannotTakeName } from "../../adapters/local-copy-rename.ts";
import { NotOnServer } from "../../adapters/local-copy.ts";
import { adapterIn } from "../../adapters/remote-vault.ts";
import { type Notices, useNotices } from "../notice/notices.ts";
import {
  type LinkProgress,
  moveOnServerRewritingLinks,
  moveRewritingLinks,
  type Rewritten,
} from "./link-rewriting.ts";
import { useMoves } from "./moves.ts";
import { useRecentNotes } from "./recent-notes.ts";
import { useRecorder } from "./recording.ts";
import { useSaving } from "./saving-context.ts";
import { useCapabilities, useVault } from "./vault-context.ts";
import { useVaultListing } from "./vault-listing.ts";

/** A file's or folder's name as notices say it: a note's without `.md`, anything else's whole. */
export const shownName = (path: NotePath): string => withoutNoteExtension(nameOf(path));

/** Why a Local Copy refused to move `from`, when `cause` says; empty when it does not. */
const whyRefused = (from: NotePath, cause: unknown): string => {
  if (cause instanceof CannotTakeName) return "這台電腦不能用這個名稱，";
  if (!(cause instanceof NotOnServer)) return "";
  const name = shownName(cause.path);
  return isWithin(cause.path, from)
    ? `「${name}」沒有同步到伺服器，`
    : `「${name}」裡有要更新的連結，但還沒同步到伺服器，`;
};

/** Says why the file at `from` was not moved to `to`; it stays until closed. */
const showNotMoved = (
  notices: Notices,
  from: NotePath,
  to: NotePath,
  error: CreateFolderError | MoveError,
) => {
  const key = `not-moved:${from}`;
  const why = match(error, {
    AlreadyExists: (): string => `已經有「${shownName(to)}」，`,
    FileNotFound: () => "它已經不在原來的位置，",
    ChangedOutside: () => "它一直在別的地方被改，",
    VaultAccessFailed: ({ cause }) => whyRefused(from, cause),
  });
  notices.show({
    key,
    tone: "warn",
    text: `${why}「${shownName(from)}」沒有${folderOf(from) === folderOf(to) ? "改名" : "搬移"}。`,
    actions: [{ label: "關閉", run: () => notices.dismiss(key) }],
  });
};

/**
 * Says a folder's move stopped partway: which file did not move, and why;
 * it and the files after it are still in the folder. Stays until closed.
 */
const showPartlyMoved = (notices: Notices, folder: NotePath, stopped: PartlyMoved) => {
  const key = `not-moved:${folder}`;
  const name = shownName(stopped.failed);
  const why = match(stopped.error, {
    AlreadyExists: (): string => `「${name}」沒有搬過去：那裡已經有「${shownName(stopped.to)}」。`,
    FileNotFound: () => `「${name}」已經不在原來的位置。`,
    ChangedOutside: () => `「${name}」一直在別的地方被改，沒有搬過去。`,
    VaultAccessFailed: () => `「${name}」沒有搬過去。`,
  });
  notices.show({
    key,
    tone: "warn",
    text: `「${shownName(folder)}」只搬了一部分，${why}`,
    actions: [{ label: "關閉", run: () => notices.dismiss(key) }],
  });
};

/** One notice for rewriting links: its progress, then how it went. */
const LINKS_NOTICE = "moving-links";

const count = new Intl.NumberFormat("zh-TW");

/** How far rewriting links is: how many notes are checked, then how many rewrites are written. */
const showProgress = (notices: Notices, { stage, done, total }: LinkProgress) =>
  notices.show({
    key: LINKS_NOTICE,
    tone: "info",
    text: `${stage === "reading" ? "正在檢查連結" : "正在更新連結"} ${count.format(done)}/${count.format(total)}`,
  });

/**
 * How rewriting the links went: how many notes changed, or that none
 * needed to, so the person knows nothing was left out. Notes whose links could not be written are listed by path
 * (two may share a name), each opening its note, and the notice stays
 * until closed.
 */
const showRewritten = (
  notices: Notices,
  { rewritten, notRewritten }: Rewritten,
  open: (path: NotePath) => void,
) => {
  if (notRewritten.length > 0) {
    const done = rewritten === 0 ? "" : `更新了 ${count.format(rewritten)} 篇筆記的連結，`;
    notices.show({
      key: LINKS_NOTICE,
      tone: "warn",
      text: `${done}這 ${count.format(notRewritten.length)} 篇筆記的連結沒有更新：`,
      notes: notRewritten.map((path) => ({
        label: withoutNoteExtension(path),
        run: () => open(path),
      })),
      actions: [{ label: "關閉", run: () => notices.dismiss(LINKS_NOTICE) }],
    });
    return;
  }
  notices.show({
    key: LINKS_NOTICE,
    tone: "info",
    text:
      rewritten === 0 ? "沒有需要更新的連結。" : `更新了 ${count.format(rewritten)} 篇筆記的連結。`,
  });
};

/** How often, in notes read, the progress is shown again. */
const PROGRESS_EVERY = 16;

/** The path of the note the address has open, if any. */
const notePathOf = (raw: string | undefined): NotePath | undefined =>
  match(parseNotePath(raw ?? ""), {
    Ok: ({ value }): NotePath | undefined => value,
    Err: () => undefined,
  });

/** Moving files in a folder: the steps, and every file's path before and after. */
const folderMoveOf = (folder: VaultFolder, to: NotePath) => {
  const plan = planFolderMove(folder, to);
  return { moves: plan.files, move: (vault: Vault) => moveFolder(vault, plan) };
};

/** Moving one file. */
const fileMoveOf = (from: NotePath, to: NotePath) => ({
  moves: new Map([[from, to]]),
  move: (vault: Vault) => moveOneFile(vault, from, to),
});

/** Who says why a move failed: `onNotMoved` has said it, or the notice is to. */
export type NotMovedSaid = "said" | "showNotice";

/**
 * Moves a file or a folder of the open vault, for the file tree; a folder
 * moves with everything in it, file by file (`moveFolder`). First every
 * change typed is written, so nothing is left to write to an old path;
 * then the files move, and the links to them in every note are rewritten
 * (ADR 0009), all of a folder's moves at once, the progress and how many
 * notes changed shown in a notice, along with the notes whose links could
 * not be written; an open note moved goes on at its new path (address,
 * breadcrumb and saving), and pages further back in the history find what
 * moved (`Moves`); `onMoved` is called; and the vault is listed
 * again, so the tree, link suggestions and embeds have the new names. A
 * move that fails says why in a notice and rewrites no link; a folder's
 * move that stops partway says which file stayed, and rewrites the links
 * the files that moved change. Either way the vault is listed again.
 * `onNotMoved`, when given, is told why a move failed first, and may say
 * it itself in place of the notice (`NotMovedSaid`). Resolves to whether
 * everything moved.
 */
export const useMoveEntry = (): ((
  from: NotePath,
  to: NotePath,
  onMoved?: () => void,
  onNotMoved?: (error: CreateFolderError | MoveError) => NotMovedSaid,
) => Promise<boolean>) => {
  const vault = useVault();
  const capabilities = useCapabilities();
  const { autosaves, openNotes } = useSaving();
  const listing = useVaultListing();
  const recentNotes = useRecentNotes();
  const moves = useMoves();
  const notices = useNotices();
  const router = useRouter();
  const recorder = useRecorder();
  const { _splat: raw } = useParams({ strict: false });
  const current = notePathOf(raw);
  return async (from, to, onMoved, onNotMoved) => {
    const operation = recorder.start("EntryMoved");
    const adapter = adapterIn({ vault, capabilities }, operation.id);
    const { renameWithLinks } = adapter.capabilities;
    operation.step("save");
    await autosaves.flush();
    operation.step("move");
    const folder = folderAt(listing.tree() ?? [], from);
    const { moves: paths, move } =
      folder === undefined ? fileMoveOf(from, to) : folderMoveOf(folder, to);
    // Listed before a file can be picked to move; with no listing, no link is rewritten.
    const files = listing.files() ?? vaultFilesOf([]);
    const result =
      renameWithLinks === undefined
        ? await moveRewritingLinks({
            vault: adapter.vault,
            files,
            moves: paths,
            move: () => move(adapter.vault),
            editorAt: openNotes.get,
            onProgress: (progress) => {
              // Reads come fast and many; rewrites, fewer and slower, each show.
              const often = progress.stage === "writing" || progress.done % PROGRESS_EVERY === 0;
              if (often || progress.done === progress.total) {
                showProgress(notices, progress);
              }
            },
          })
        : await moveOnServerRewritingLinks({
            files,
            moves: paths,
            renameWithLinks: (beforeMove) => renameWithLinks(from, to, beforeMove),
            editorAt: openNotes.get,
          });
    const pathOf = folder === undefined ? fileAt : folderPath;
    const about = {
      how: folderOf(from) === folderOf(to) ? "rename" : "move",
      path: pathOf(from),
      to: pathOf(to),
      planned: paths.size,
    } as const;
    switch (result._tag) {
      case "Ok": {
        const { moved, stopped, rewritten, notRewritten } = result.value;
        operation.end({
          ...about,
          outcome: stopped === undefined ? "moved" : "partly",
          files: moved.size,
          rewritten,
          notRewritten: notRewritten.length,
          ...(stopped === undefined
            ? {}
            : { ...failureOf(stopped.error), stoppedAt: fileAt(stopped.failed) }),
        });
        recentNotes.moved(moved);
        moves.add(stopped === undefined ? [[from, to]] : moved);
        showRewritten(notices, result.value, (path) => {
          void router.navigate({ to: "/n/$", params: { _splat: path } });
        });
        const movedCurrent = current === undefined ? undefined : moved.get(current);
        if (movedCurrent !== undefined) {
          void router.navigate({ to: "/n/$", params: { _splat: movedCurrent }, replace: true });
        }
        if (stopped !== undefined) showPartlyMoved(notices, from, stopped);
        else onMoved?.();
        await listing.list();
        return stopped === undefined;
      }
      case "Err":
        operation.end({
          ...about,
          outcome: "failed",
          files: 0,
          rewritten: 0,
          notRewritten: 0,
          ...failureOf(result.error),
        });
        notices.dismiss(LINKS_NOTICE);
        // Some of it may have changed all the same (a folder created before a move failed).
        await listing.list();
        if (onNotMoved?.(result.error) !== "said") showNotMoved(notices, from, to, result.error);
        return false;
      default:
        return unreachable(result);
    }
  };
};
