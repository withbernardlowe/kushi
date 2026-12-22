import { filesIn, type NotePath, type VaultFolder } from "@kushi/core/core/vault/index.ts";
import { shownName } from "./moving.ts";

/** What the delete dialog asks about: the files that would go, and how it words that. */
export type DeleteQuestion = {
  /** Every file that would be deleted; links between them do not count. */
  readonly targets: readonly NotePath[];
  readonly title: string;
  /** What the warning says before listing the `count` notes that link to `targets`. */
  readonly linkedFrom: (count: number) => string;
  /** What a screen reader is told when every note was read and none does; the screen shows nothing. */
  readonly notLinked: string;
};

/** Asks about deleting the one file at `path`. */
export const aboutFile = (path: NotePath): DeleteQuestion => ({
  targets: [path],
  title: `刪除「${shownName(path)}」？`,
  linkedFrom: (count) => `有 ${count} 篇筆記連到它，刪除後這些連結會找不到筆記：`,
  notLinked: "沒有筆記連到它。",
});

/** Asks about deleting `folder`, as listed now, with every file in it. */
export const aboutFolder = (folder: VaultFolder): DeleteQuestion => {
  const targets = filesIn(folder.children).map((file) => file.path);
  const files = targets.length === 0 ? "" : `和裡面的 ${targets.length} 個檔案`;
  return {
    targets,
    title: `刪除目錄「${folder.name}」${files}？`,
    linkedFrom: (count) => `目錄外有 ${count} 篇筆記連到裡面的檔案：`,
    notLinked: "目錄外沒有筆記連到裡面的檔案。",
  };
};
