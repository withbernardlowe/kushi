import { resolveLink, type VaultFiles } from "@kushi/core/core/links/index.ts";
import {
  isNote,
  nameOf,
  type NotePath,
  withoutNoteExtension,
} from "@kushi/core/core/vault/index.ts";
import type { LinkFiles } from "../../editor/view/index.ts";
import { type Notices, showClosableWarning } from "../notice/notices.ts";

/** One notice for all the links of a note: the last one tried is the one it is about. */
const NOTICE_KEY = "link-not-opened";

/** Opens the internal links (內部連結) of one note. */
export type LinkOpener = {
  /**
   * Opens the note a link names, `target` being what it writes without a
   * heading. When there is no such note, or the file is not a note, says so
   * and stays. Before the vault is first listed, waits for the list.
   */
  readonly open: (target: string) => void;
  /** The note closes: stops waiting, and takes away what was said of its links. */
  readonly close: () => void;
};

export const createLinkOpener = (note: {
  readonly files: LinkFiles;
  /** Where the note writing the links is now; a move changes it. */
  readonly writer: () => NotePath;
  readonly open: (path: NotePath) => void;
  readonly notices: Notices;
}): LinkOpener => {
  const { files, writer, notices } = note;
  let stopWaiting = () => {};

  const openIn = (listed: VaultFiles, target: string) => {
    const path = resolveLink(listed, writer(), target);
    if (path === undefined) {
      showClosableWarning(notices, NOTICE_KEY, `找不到筆記「${withoutNoteExtension(target)}」。`);
    } else if (!isNote(path)) {
      showClosableWarning(notices, NOTICE_KEY, `「${nameOf(path)}」不是筆記，不能在這裡打開。`);
    } else if (path !== writer()) {
      note.open(path);
    }
  };

  return {
    open: (target) => {
      stopWaiting();
      notices.dismiss(NOTICE_KEY);
      // A heading in this same note: it is open already.
      if (target === "") return;
      const now = files.current();
      if (now !== undefined) {
        openIn(now, target);
        return;
      }
      stopWaiting = files.onChange(() => {
        const listed = files.current();
        if (listed === undefined) return;
        stopWaiting();
        openIn(listed, target);
      });
    },
    close: () => {
      stopWaiting();
      notices.dismiss(NOTICE_KEY);
    },
  };
};
