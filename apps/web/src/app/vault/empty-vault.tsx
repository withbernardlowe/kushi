/** Which EmptyVault screen to show, and what its buttons do. */
export type EmptyVaultProps =
  /** This browser cannot open a folder on the computer. */
  | { readonly kind: "unsupported" }
  /** No vault yet. */
  | { readonly kind: "open"; readonly onOpen: () => void }
  /** The vault opened last time, waiting for the browser's permission. */
  | {
      readonly kind: "resume";
      readonly name: string;
      readonly onResume: () => void;
      readonly onOpen: () => void;
    };

/**
 * The whole screen before a vault is open (EmptyVault in
 * docs/design-system.md): no sidebar, no topbar, only what can be done.
 */
export const EmptyVault = (props: EmptyVaultProps) => (
  <div className="empty-vault">
    {props.kind === "unsupported" ? (
      <p>這個瀏覽器不能開啟電腦上的目錄。請改用 Chrome 或 Edge。</p>
    ) : props.kind === "open" ? (
      <>
        <p>選一個裝 Markdown 檔案的目錄當作筆記庫。</p>
        <button type="button" className="button" onClick={props.onOpen}>
          開啟目錄
        </button>
      </>
    ) : (
      <>
        <p>要繼續讀寫「{props.name}」，需要瀏覽器的許可。</p>
        <button type="button" className="button" onClick={props.onResume}>
          繼續使用「{props.name}」
        </button>
        <button type="button" className="empty-vault-other" onClick={props.onOpen}>
          開啟其他目錄
        </button>
      </>
    )}
  </div>
);
