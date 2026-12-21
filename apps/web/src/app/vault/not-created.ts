import {
  type CreateNoteError,
  nameOf,
  type NotePath,
  withoutNoteExtension,
} from "@kushi/core/core/vault/index.ts";
import { match } from "@kushi/core/lib/result/index.ts";
import type { Notices } from "../notice/notices.ts";

/** Says the note at `path` was not created; it stays until closed. */
export const showNotCreated = (notices: Notices, path: NotePath, error: CreateNoteError) => {
  const key = `not-created:${path}`;
  const why = match(error, {
    AlreadyExists: (): string => "那裡已經有同名的檔案，",
    FileNotFound: () => "它的目錄位置上有一個檔案，",
    VaultAccessFailed: () => "",
  });
  notices.show({
    key,
    tone: "warn",
    text: `${why}「${withoutNoteExtension(nameOf(path))}」沒有建立。`,
    actions: [{ label: "關閉", run: () => notices.dismiss(key) }],
  });
};
