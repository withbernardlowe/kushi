import { useEffect, useId, useRef, useState } from "react";
import type { ServerSignIn, ServerTrouble, SignInFailed } from "../../adapters/vault-source.ts";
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

/** Moves focus into `form`'s first field as it shows: the person just asked for it. */
const useFocusFirstField = () => {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    form.current?.querySelector("input")?.focus();
  }, []);
  return form;
};

/**
 * 連到 Kushi 伺服器 on the vault list: a form for the server's address.
 * Signing in leaves the app for the server's sign-in page; a server that
 * cannot be used says why, here, before that.
 */
export const ServerConnect = ({ server }: { readonly server: ServerSignIn }) => {
  const [address, setAddress] = useState(server.suggestedAddress);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const fieldId = useId();
  const form = useFocusFirstField();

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
      ref={form}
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

/** 在伺服器建立筆記庫… on the vault list: a form for the new vault's name. */
export const CreateServerVault = (props: {
  readonly onCreate: (name: string) => Promise<boolean>;
}) => {
  const [name, setName] = useState("");
  const [failed, setFailed] = useState(false);
  const fieldId = useId();
  const form = useFocusFirstField();
  return (
    <form
      ref={form}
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
  );
};
