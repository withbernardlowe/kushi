/**
 * Moving files in the open vault from inside Kushi (改名 is a move within
 * the same folder): the flow the file tree runs, so the moves Kushi makes
 * all go the same way. Moves found outside Kushi are never taken for
 * renames here; they show as a file gone and one added.
 */
import { useParams, useRouter } from "@tanstack/react-router";
import { vaultFilesOf } from "../../core/links/index.ts";
import {
  folderOf,
  type MoveFileError,
  nameOf,
  type NotePath,
  parseNotePath,
  type ReadVersionError,
  type Vault,
  withoutNoteExtension,
} from "../../core/vault/index.ts";
import { type AsyncResult, match, unreachable } from "../../lib/result/index.ts";
import { type Notices, useNotices } from "../notice/notices.ts";
import { moveRewritingLinks, type Rewritten } from "./link-rewriting.ts";
import { useSaving } from "./saving-context.ts";
import { useVault } from "./vault-context.ts";
import { useVaultListing } from "./vault-listing.ts";

/** How many times a move is tried when the file keeps changing outside in between. */
const MOVE_TRIES = 3;

export type MoveError = MoveFileError | ReadVersionError;

/**
 * Moves the file at `from` to `to`. A move does not touch the content, so a
 * file changed outside between reading its version and moving it is moved
 * at its new version, up to `MOVE_TRIES` times.
 */
export const moveOneFile = async (
  vault: Vault,
  from: NotePath,
  to: NotePath,
  tries = MOVE_TRIES,
): AsyncResult<void, MoveError> => {
  const version = await vault.readVersion(from);
  if (version._tag === "Err") return version;
  const moved = await vault.moveFile(from, to, version.value);
  if (moved._tag === "Err" && moved.error._tag === "ChangedOutside" && tries > 1) {
    return moveOneFile(vault, from, to, tries - 1);
  }
  return moved;
};

/** A file's name as notices say it: a note's without `.md`, any other file's whole. */
const shownName = (path: NotePath): string => withoutNoteExtension(nameOf(path));

/** Says why the file at `from` was not moved to `to`; it stays until closed. */
const showNotMoved = (notices: Notices, from: NotePath, to: NotePath, error: MoveError) => {
  const key = `not-moved:${from}`;
  const why = match(error, {
    AlreadyExists: (): string => `已經有「${shownName(to)}」，`,
    FileNotFound: () => "它已經不在原來的位置，",
    ChangedOutside: () => "它一直在別的地方被改，",
    VaultAccessFailed: () => "",
  });
  notices.show({
    key,
    tone: "warn",
    text: `${why}「${shownName(from)}」沒有${folderOf(from) === folderOf(to) ? "改名" : "搬移"}。`,
    actions: [{ label: "關閉", run: () => notices.dismiss(key) }],
  });
};

/** One notice for rewriting links: its progress, then how it went. */
const LINKS_NOTICE = "moving-links";

const count = new Intl.NumberFormat("zh-TW");

/** How far rewriting links is: how many notes are read, of how many. */
const showProgress = (notices: Notices, read: number, total: number) =>
  notices.show({
    key: LINKS_NOTICE,
    tone: "info",
    text: `正在更新連結 ${count.format(read)}/${count.format(total)}`,
  });

/**
 * How rewriting the links went: how many notes changed, nothing to say when
 * none did. Notes whose links could not be written are listed by path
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
  if (rewritten === 0) {
    notices.dismiss(LINKS_NOTICE);
    return;
  }
  notices.show({
    key: LINKS_NOTICE,
    tone: "info",
    text: `更新了 ${count.format(rewritten)} 篇筆記的連結。`,
  });
};

/** How often, in notes read, the progress is shown again. */
const PROGRESS_EVERY = 16;

/** The note the address has open, if any. */
const openNote = (raw: string | undefined): NotePath | undefined =>
  match(parseNotePath(raw ?? ""), {
    Ok: ({ value }): NotePath | undefined => value,
    Err: () => undefined,
  });

/**
 * Moves a file of the open vault, for the file tree. First every change
 * typed is written, so nothing is left to write to the old path; then the
 * file moves, and the links to it in every note are rewritten (ADR 0009),
 * the progress and how many notes changed shown in a notice, along with
 * the notes whose links could not be written; an open note
 * moved goes on at its new path (address, breadcrumb and saving); and the
 * vault is listed again, so the tree, link suggestions and embeds have the
 * new name. A move that fails says why in a notice and changes nothing.
 * Resolves to whether the file moved.
 */
export const useMoveFile = (): ((from: NotePath, to: NotePath) => Promise<boolean>) => {
  const vault = useVault();
  const { autosaves } = useSaving();
  const listing = useVaultListing();
  const notices = useNotices();
  const router = useRouter();
  const { _splat: raw } = useParams({ strict: false });
  const current = openNote(raw);
  return async (from, to) => {
    await autosaves.flush();
    const moved = await moveRewritingLinks({
      vault,
      // Listed before a file can be picked to move; with no listing, no link is rewritten.
      files: listing.files() ?? vaultFilesOf([]),
      moves: new Map([[from, to]]),
      move: () => moveOneFile(vault, from, to),
      onProgress: (read, total) => {
        if (read % PROGRESS_EVERY === 0 || read === total) showProgress(notices, read, total);
      },
    });
    switch (moved._tag) {
      case "Ok":
        showRewritten(notices, moved.value, (path) => {
          void router.navigate({ to: "/n/$", params: { _splat: path } });
        });
        if (current === from) {
          void router.navigate({ to: "/n/$", params: { _splat: to }, replace: true });
        }
        await listing.list();
        return true;
      case "Err":
        notices.dismiss(LINKS_NOTICE);
        showNotMoved(notices, from, to, moved.error);
        return false;
      default:
        return unreachable(moved);
    }
  };
};
