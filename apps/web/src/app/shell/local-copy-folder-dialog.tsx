import { useEffect, useId, useRef } from "react";
import type { FolderToUpload } from "../../adapters/remote-vault.ts";

/** A folder picked for 同步到電腦上的目錄 that is not empty: what the dialog asks or says. */
export type NonEmptyFolder =
  /** The folder holds files, the vault none: upload them and sync? */
  | { readonly _tag: "UploadExisting"; readonly survey: FolderToUpload }
  /** Both hold files (or the folder is bound to another vault): refused. */
  | { readonly _tag: "NotEmpty"; readonly folder: string };

type LocalCopyFolderDialogProps = {
  readonly picked: NonEmptyFolder;
  /** The vault's name, as the title says it. */
  readonly vaultName: string;
  /** 上傳並同步. */
  readonly onUpload: () => void;
  /** 選其他目錄…: asks for a folder again. */
  readonly onPickOther: () => void;
  /** Closed without either: 取消, Esc or a click outside. */
  readonly onClose: () => void;
};

const counted = (count: number): string => count.toLocaleString("zh-TW");

/** What the upload does: the vault is empty, the folder's files go up, and both stay in sync. */
const uploadText = (survey: FolderToUpload, vaultName: string): string =>
  `「${vaultName}」現在是空的。目錄裡的 ${counted(survey.notes)} 篇筆記和 ` +
  `${counted(survey.others)} 個其他檔案會上傳到「${vaultName}」，之後這個目錄和「${vaultName}」保持同步。`;

/** Why a folder cannot sync with the vault, and what to do instead. */
const refusalText = (folder: string, vaultName: string): string =>
  `「${folder}」和「${vaultName}」都已經有檔案。請選一個空目錄；` +
  `要把「${folder}」裡的檔案放進「${vaultName}」，請把它拖到目錄樹上匯入。`;

/** What is not uploaded, and where the rules are, under the confirmation. */
const leftOutText = (survey: FolderToUpload): string => {
  const where = `目錄裡的 .kushi/ignore`;
  const rules = survey.hasRules ? `規則在${where}` : `規則寫進${where}`;
  if (survey.leftOut === 0) return `${rules}，符合規則的檔案不上傳。`;
  const more =
    survey.leftOut > survey.leftOutNames.length ? ` 等 ${counted(survey.leftOut)} 項` : "";
  return `不上傳：${survey.leftOutNames.join("、")}${more}，${rules}。`;
};

/** △ with a mark: the warn icon (Icons in docs/design-system.md), 16px, 1.5 stroke. */
const WarnIcon = () => (
  <svg
    className="local-copy-warning-icon"
    viewBox="0 0 16 16"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M8 2 14.5 13.5h-13z" />
    <path d="M8 6.5v3M8 11.5v.01" />
  </svg>
);

/**
 * After a folder is picked for 同步到電腦上的目錄 that is not empty (Dialog in
 * docs/design-system.md): into an empty vault, the confirmation that its
 * files are uploaded and synced from now on, and what is left out; when
 * both hold files, why it cannot be, and 選其他目錄…. It opens as it
 * mounts; unmount it once it closes.
 */
export const LocalCopyFolderDialog = (props: LocalCopyFolderDialogProps) => {
  const { picked, vaultName } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const ids = useId();
  // Ending once: a button closes the dialog, which fires `close` too.
  const ended = useRef(false);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const end = (then: () => void) => {
    if (ended.current) return;
    ended.current = true;
    dialog.current?.close();
    then();
  };

  return (
    <dialog
      ref={dialog}
      className="dialog local-copy-folder-dialog"
      aria-labelledby={`${ids}-title`}
      closedby="any"
      onClose={() => end(props.onClose)}
    >
      {picked._tag === "UploadExisting" ? (
        <>
          <h1 id={`${ids}-title`} className="dialog-title">
            把「{picked.survey.folder}」目錄和「{vaultName}」同步？
          </h1>
          <p className="dialog-text">{uploadText(picked.survey, vaultName)}</p>
          <p className="dialog-text">{leftOutText(picked.survey)}</p>
          <div className="dialog-actions">
            <button type="button" className="button" onClick={() => end(props.onClose)}>
              取消
            </button>
            <button
              type="button"
              className="button button-primary"
              onClick={() => end(props.onUpload)}
            >
              上傳並同步
            </button>
          </div>
        </>
      ) : (
        <>
          <h1 id={`${ids}-title`} className="dialog-title">
            不能把「{picked.folder}」和「{vaultName}」同步
          </h1>
          <p className="local-copy-warning">
            <WarnIcon />
            <span>{refusalText(picked.folder, vaultName)}</span>
          </p>
          <div className="dialog-actions">
            <button
              type="button"
              className="button button-primary"
              onClick={() => end(props.onPickOther)}
            >
              選其他目錄…
            </button>
          </div>
        </>
      )}
    </dialog>
  );
};
