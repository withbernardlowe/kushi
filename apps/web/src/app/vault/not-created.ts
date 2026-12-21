import {
  type CreateNoteError,
  nameOf,
  type NotePath,
  withoutNoteExtension,
} from "@kushi/core/core/vault/index.ts";
import { match } from "@kushi/core/lib/result/index.ts";
import { type Notices, showClosableWarning } from "../notice/notices.ts";

/** Says the note at `path` was not created; it stays until closed. */
export const showNotCreated = (notices: Notices, path: NotePath, error: CreateNoteError) => {
  const why = match(error, {
    AlreadyExists: (): string => "那裡已經有同名的檔案，",
    FileNotFound: () => "它的目錄位置上有一個檔案，",
    VaultAccessFailed: () => "",
  });
  showClosableWarning(
    notices,
    `not-created:${path}`,
    `${why}「${withoutNoteExtension(nameOf(path))}」沒有建立。`,
  );
};
