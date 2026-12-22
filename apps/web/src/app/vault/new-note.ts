import { useNavigate } from "@tanstack/react-router";
import { type NotePath, untitledNotePath, type Vault } from "@kushi/core/core/vault/index.ts";
import { match } from "@kushi/core/lib/result/index.ts";
import { showClosableWarning, useNotices } from "../notice/notices.ts";
import { showNotCreated } from "./not-created.ts";
import { renamingOff, showRenamingOff, useRemoteStatus } from "./remote-status.ts";
import { useSaving } from "./saving-context.ts";
import { useVaultListing } from "./vault-listing.ts";

/** How many 未命名 names 新增筆記 tries, each taken outside Kushi meanwhile, before it gives up. */
const NEW_NOTE_ATTEMPTS = 5;

/**
 * 新增筆記 in `vault`, the open vault, for the file tree's menu and for the
 * command (the sidebar's ＋ 新增筆記, the command palette), so all go the
 * same way. Makes a note in `folder` (the root when undefined) under the
 * first free 未命名 name, calls `onMade` and opens the note, its note name
 * to be typed. A name taken outside Kushi since the vault was listed is
 * listed again and the next one tried, a few times at most. While
 * renaming is off (`renamingOff`), as offline on a remote vault, the note is
 * made all the same (ADR 0011), but cannot be named: the caret goes to its
 * text, and a notice says why.
 */
export const useNewNote = (
  vault: Vault,
): ((folder: NotePath | undefined, onMade?: (path: NotePath) => void) => Promise<void>) => {
  const listing = useVaultListing();
  const notices = useNotices();
  const { openNotes } = useSaving();
  const navigate = useNavigate();
  const namingOff = renamingOff(useRemoteStatus(vault));

  /** Makes the note and resolves to its path; undefined when it was not made, a notice saying why. */
  const make = async (folder: NotePath | undefined): Promise<NotePath | undefined> => {
    const tried: NotePath[] = [];
    for (let attempt = 0; attempt < NEW_NOTE_ATTEMPTS; attempt += 1) {
      const path = untitledNotePath(folder, listing.tree() ?? [], tried);
      const made = await vault.createNote(path, "");
      if (made._tag === "Ok") return path;
      const { error } = made;
      const tryNext = match(error, {
        // Taken outside Kushi since the vault was listed: the next name is tried.
        AlreadyExists: () => true,
        FileNotFound: () => false,
        VaultAccessFailed: () => false,
      });
      if (!tryNext) {
        showNotCreated(notices, path, error);
        return undefined;
      }
      tried.push(path);
      await listing.list();
    }
    showClosableWarning(notices, "new-note-failed", "「未命名」的名稱都被佔用了，筆記沒有建立。");
    return undefined;
  };

  return async (folder, onMade) => {
    const path = await make(folder);
    if (path === undefined) return;
    onMade?.(path);
    void listing.list();
    if (namingOff !== undefined) {
      openNotes.focusOnceOpen(path);
      showRenamingOff(notices, namingOff);
    } else {
      openNotes.editName(path);
    }
    void navigate({ to: "/n/$", params: { _splat: path } });
  };
};
