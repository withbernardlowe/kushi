import { useId, useState } from "react";
import type { ServerSignIn, ServerTrouble, SignInFailed } from "../../adapters/vault-source.ts";
import type { VaultSummary } from "@kushi/core/sync/http-server-vault.ts";
import { match, unreachable } from "@kushi/core/lib/result/index.ts";

/** A server's address as people write it: its host, without the scheme. */
export const hostOf = (server: string): string =>
  URL.canParse(server) ? new URL(server).host : server;

/** What to say when a Kushi server cannot be used. */
export const troubleText = (server: string, trouble: ServerTrouble | "invalidAddress"): string => {
  switch (trouble) {
    case "outdatedServer":
      return `請更新你的 Kushi 伺服器：${hostOf(server)} 的版本比這個 Kushi 舊。`;
    case "outdatedApp":
      return `${hostOf(server)} 的版本比這個 Kushi 新，請重新整理頁面更新 Kushi。`;
    case "unreachable":
      return `連不上 Kushi 伺服器 ${hostOf(server)}。`;
    case "signedOut":
      return `要繼續使用 ${hostOf(server)} 上的筆記庫，請重新登入。`;
    case "invalidAddress":
      return "這不是伺服器的網址。";
    default:
      return unreachable(trouble);
  }
};

/**
 * 連到 Kushi 伺服器 on the empty screen: a quiet link that opens a form for
 * the server's address. Signing in leaves the app for the server's sign-in
 * page; a server that cannot be used says why, here, before that.
 */
export const ServerConnect = ({ server }: { readonly server: ServerSignIn }) => {
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState(server.suggestedAddress);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const fieldId = useId();

  if (!open) {
    return (
      <button type="button" className="empty-vault-other" onClick={() => setOpen(true)}>
        連到 Kushi 伺服器
      </button>
    );
  }

  const signIn = async () => {
    setBusy(true);
    setProblem(undefined);
    const signedIn = await server.signIn(address);
    setBusy(false);
    match(signedIn, {
      // The browser is on its way to the server's sign-in page.
      Ok: () => undefined,
      Err: ({ error }: { error: SignInFailed }) => setProblem(troubleText(address, error.reason)),
    });
  };

  return (
    <form
      className="server-connect"
      onSubmit={(event) => {
        event.preventDefault();
        void signIn();
      }}
    >
      <label htmlFor={fieldId}>伺服器網址</label>
      <input
        id={fieldId}
        className="text-field"
        type="text"
        inputMode="url"
        autoComplete="url"
        spellCheck={false}
        required
        value={address}
        onChange={(event) => setAddress(event.currentTarget.value)}
      />
      <button type="submit" className="button" disabled={busy}>
        登入
      </button>
      {problem !== undefined && (
        <p className="server-connect-problem" role="alert">
          {problem}
        </p>
      )}
    </form>
  );
};

/** Picking a vault on the server signed in to, or creating the first. */
export const ChooseServerVault = (props: {
  readonly server: string;
  readonly vaults: readonly VaultSummary[];
  readonly onChoose: (vault: VaultSummary) => void;
  readonly onCreate: (name: string) => Promise<boolean>;
}) => {
  const [name, setName] = useState("");
  const [failed, setFailed] = useState(false);
  const fieldId = useId();
  return (
    <>
      {props.vaults.length === 0 ? (
        <p>{hostOf(props.server)} 上還沒有筆記庫。</p>
      ) : (
        <>
          <p>要打開 {hostOf(props.server)} 上的哪個筆記庫？</p>
          <ul className="server-vaults">
            {props.vaults.map((vault) => (
              <li key={vault.id}>
                <button type="button" className="button" onClick={() => props.onChoose(vault)}>
                  {vault.name}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <form
        className="server-connect"
        onSubmit={(event) => {
          event.preventDefault();
          void props.onCreate(name.trim()).then((created) => setFailed(!created));
        }}
      >
        <label htmlFor={fieldId}>筆記庫名稱</label>
        <input
          id={fieldId}
          className="text-field"
          required
          maxLength={64}
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
        />
        <button type="submit" className="button">
          建立筆記庫
        </button>
        {failed && (
          <p className="server-connect-problem" role="alert">
            建立不了這個筆記庫，可能已經有同名的筆記庫。
          </p>
        )}
      </form>
    </>
  );
};
