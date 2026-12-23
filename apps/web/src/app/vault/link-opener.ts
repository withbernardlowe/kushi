import { resolveLink } from "@kushi/core/core/links/index.ts";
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
   * heading. When it cannot (no such note, a file that is not a note, a
   * vault not listed yet), says so and stays.
   */
  readonly open: (target: string) => void;
  /** The note closes: takes away what was said of its links. */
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
  const say = (text: string) => showClosableWarning(notices, NOTICE_KEY, text);
  const close = () => notices.dismiss(NOTICE_KEY);

  const open = (target: string) => {
    close();
    // A heading in this same note: it is open already.
    if (target === "") return;
    const listed = files.current();
    if (listed === undefined) {
      say("還沒列完筆記庫的檔案，等一下再點一次。");
      return;
    }
    const path = resolveLink(listed, writer(), target);
    if (path === undefined) say(`找不到筆記「${withoutNoteExtension(target)}」。`);
    else if (!isNote(path)) say(`「${nameOf(path)}」不是筆記，不能在這裡打開。`);
    else if (path !== writer()) note.open(path);
  };

  return { open, close };
};
