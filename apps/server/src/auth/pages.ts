// The server's own pages for passkeys: /setup, /login and /account. Plain
// HTML from the Worker with a small inline script, so they work without the
// app's static files (a server deployed without the app has them too).
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { Env } from "../env.ts";
import { accountGrants, type GrantView } from "../oauth/grants.ts";
import { type AccountView, MAX_NAME_LENGTH, type PasskeySummary } from "./account-object.ts";
import { accounts, currentAccount } from "./session.ts";
import type { VaultSummary } from "@kushi/core/sync/http-server-vault.ts";
import type { KeyView } from "../access/integration-keys.ts";
import { escape } from "./html.ts";
import {
  KEYS_SCRIPT,
  keysMissingTargets,
  keysSection,
  prefillKeyForm,
} from "./integration-keys-page.ts";

// The design system's tokens (apps/web/src/app/styles/tokens.css) these
// pages use, copied: the server cannot reach the app's built CSS.
const STYLE = `
:root {
  color-scheme: light dark;
  --paper: light-dark(#edebe7, #262626);
  --paper-raised: light-dark(#f4f3f1, #2c2c2c);
  --label: light-dark(#dbd9d5, #303030);
  --ink: light-dark(#363431, #d1d1d1);
  --ink-quote: light-dark(#565451, #c2c2c2);
  --ink-muted: light-dark(#757370, #999999);
  --line: light-dark(#d7d5d1, #363636);
  --line-strong: light-dark(#c5c3bf, #4a4a4a);
  --focus-ring: light-dark(#44638a, #87a6cc);
  --warn: light-dark(#8a5a00, #e0b45c);
  --warn-soft: light-dark(#f6ead2, #33291a);
  --danger: light-dark(#a3332a, #ef8f83);
  --font-sans:
    "Kushi CJK Punct Sans", "Inter Variable", "Noto Sans TC Variable", "Noto Sans SC Variable",
    "Noto Sans JP Variable", sans-serif;
  --font-mono:
    "JetBrains Mono Variable", "Noto Sans TC Variable", "Noto Sans SC Variable",
    "Noto Sans JP Variable", monospace;
  --ui-body: 400 13px/20px var(--font-sans);
  --ui-section: 400 12px/16px var(--font-sans);
  --ui-touch: 400 16px/24px var(--font-sans);
  --note-body: 350 16px/round(1.7em, 1px) var(--font-sans);
  --note-h1: 700 25.6px/round(1.3em, 1px) var(--font-sans);
  --note-h2: 700 20.8px/round(1.3em, 1px) var(--font-sans);
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--paper);
  color: var(--ink);
  font: var(--note-body);
  text-autospace: normal;
  overflow-wrap: anywhere;
}
main { max-width: 36em; margin: 0 auto; padding: 48px 24px; }
h1 { font: var(--note-h1); margin: 0 0 16px; }
h2 { font: var(--note-h2); margin: 48px 0 12px; }
p { margin: 0 0 16px; }
.muted { font: var(--ui-body); color: var(--ink-muted); }
button {
  font: var(--ui-body);
  min-height: 32px;
  padding: 4px 12px;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  background: transparent;
  color: var(--ink-muted);
  cursor: pointer;
}
button:hover:not(:disabled) { background: var(--label); color: var(--ink); }
button:disabled { cursor: default; opacity: 0.5; }
button.primary { background: var(--ink); border-color: var(--ink); color: var(--paper); }
button.primary:hover:not(:disabled) { background: var(--ink); color: var(--paper); }
button.danger { color: var(--danger); border-color: var(--danger); }
:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
input {
  font: var(--ui-body);
  min-height: 32px;
  padding: 4px 8px;
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  background: var(--paper-raised);
  color: var(--ink);
}
form.inline:not([hidden]) { display: flex; gap: 8px; align-items: end; flex-wrap: wrap; }
label { display: grid; gap: 4px; font: var(--ui-section); color: var(--ink-muted); }
ul.passkeys, ul.grants, ul.keys { list-style: none; margin: 0 0 16px; padding: 0; border-top: 1px solid var(--line); }
ul.passkeys li, ul.grants li, ul.keys li {
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
  padding: 12px 0;
  border-bottom: 1px solid var(--line);
}
.passkey-name, .grant-name, .key-name { font: var(--ui-body); color: var(--ink); }
.passkey-meta, .grant-meta, .key-meta { font: var(--ui-section); color: var(--ink-muted); }
.key-meta.warn { color: var(--warn); }
.key-actions { display: flex; gap: 8px; flex-shrink: 0; }
.key-rename { margin: 4px 0; }
.nested { padding-inline-start: 24px; }
.hint { font: var(--ui-section); color: var(--ink-quote); margin: 0; }
.path-field:not([hidden]) { display: grid; gap: 4px; padding-inline-start: 24px; }
.path-field input { font-family: var(--font-mono); }
label.choice:has(input:disabled) { color: var(--ink-muted); opacity: 0.6; }
form.card:not([hidden]) {
  background: var(--paper-raised);
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 24px;
  display: grid;
  gap: 20px;
}
form.card fieldset { margin: 0; }
.card-title { font: var(--ui-body); font-weight: 600; color: var(--ink); }
.key-shown { display: flex; gap: 8px; align-items: center; margin: 0 0 12px; }
.key-shown code {
  flex: 1;
  min-width: 0;
  background: var(--paper-raised);
  border: 1px solid var(--line-strong);
  border-radius: 6px;
  padding: 8px 10px;
  overflow-wrap: anywhere;
}
.weak {
  font: var(--ui-section);
  color: var(--warn);
  border: 1px solid var(--warn);
  border-radius: 3px;
  padding: 0 4px;
  margin-inline-start: 4px;
}
.notice {
  font: var(--ui-body);
  color: var(--ink);
  background: var(--warn-soft);
  border: 1px solid var(--warn);
  border-radius: 6px;
  padding: 12px;
  margin: 0 0 16px;
}
[role="status"]:empty { display: none; }
[role="status"] { font: var(--ui-body); color: var(--ink-quote); margin: 16px 0 0; }
footer { margin-top: 48px; }
fieldset { border: 0; padding: 0; margin: 0 0 24px; display: grid; gap: 8px; }
legend { font: var(--ui-section); color: var(--ink-muted); padding: 0; margin-bottom: 8px; }
label.choice { display: flex; gap: 8px; align-items: center; font: var(--ui-body); color: var(--ink); }
label.choice.nested { padding-inline-start: 24px; }
input[type="radio"], input[type="checkbox"] { accent-color: var(--ink); min-height: auto; }
.actions { display: flex; gap: 8px; }
a { color: inherit; text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 2px; }
code { font-family: var(--font-mono); font-size: 0.88em; }
pre {
  font: var(--ui-body);
  background: var(--paper-raised);
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 12px;
  margin: 0 0 16px;
  overflow-x: auto;
}
pre code { font-size: inherit; white-space: pre; }
@media (width < 720px) { main { padding: 24px 16px; } }
@media (pointer: coarse) {
  button { font: var(--ui-touch); min-height: 44px; padding-inline: 16px; }
  input:not([type="radio"], [type="checkbox"]) { font: var(--ui-touch); min-height: 44px; }
  label.choice { font: var(--ui-touch); min-height: 44px; }
}
`;

// Browser code shared by the three pages. Plain JavaScript in a string: the
// server's TypeScript has no DOM types. It uses the WebAuthn JSON helpers
// (Baseline 2025) and feature-detects the Signal API.
const SCRIPT = `
const status = document.querySelector("[role=status]");
const say = (text) => { status.textContent = text; };
const post = (path, body, method = "POST") =>
  fetch(path, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const problemOf = async (response) => {
  const body = await response.json().catch(() => ({}));
  return body.error ?? "伺服器回應 " + response.status + "。";
};
const supported = () =>
  "PublicKeyCredential" in window &&
  typeof PublicKeyCredential.parseCreationOptionsFromJSON === "function";
const cancelled = (error) => error.name === "NotAllowedError" || error.name === "AbortError";

/** Creates a passkey for options from the server; null if the person cancelled. */
const createPasskey = async (optionsJSON) => {
  const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(optionsJSON);
  try {
    return (await navigator.credentials.create({ publicKey })).toJSON();
  } catch (error) {
    if (cancelled(error)) return null;
    if (error.name === "InvalidStateError") {
      say("這個 passkey 管理工具裡已經有這個帳號的 passkey。");
      return null;
    }
    throw error;
  }
};
const forget = async (rpId, credentialId) => {
  if (!PublicKeyCredential.signalUnknownCredential) return;
  await PublicKeyCredential.signalUnknownCredential({ rpId, credentialId }).catch(() => {});
};
const run = (button, action) => {
  button.addEventListener("click", async () => {
    button.disabled = true;
    say("");
    try {
      await action();
    } catch (error) {
      say("發生錯誤：" + error.message);
    } finally {
      button.disabled = false;
    }
  });
};
for (const time of document.querySelectorAll("time[datetime]")) {
  time.textContent = new Date(time.dateTime).toLocaleString(
    undefined,
    "day" in time.dataset ? { dateStyle: "medium" } : { dateStyle: "medium", timeStyle: "short" },
  );
}

const page = document.body.dataset.page;
// Revoking a client needs no passkey, so it works in any browser.
for (const button of document.querySelectorAll("[data-revoke-grant]")) {
  run(button, async () => {
    const revoked = await post("/auth/grants/" + button.dataset.revokeGrant, undefined, "DELETE");
    if (!revoked.ok) return say(await problemOf(revoked));
    location.reload();
  });
}
${KEYS_SCRIPT}if (!supported()) {
  for (const button of document.querySelectorAll("[data-passkey]")) button.disabled = true;
  say("這個瀏覽器不支援 passkey。請改用新版的 Chrome、Edge、Safari 或 Firefox。");
} else if (page === "setup") {
  const code = location.hash.slice(1);
  const button = document.querySelector("#register");
  if (code === "") {
    button.disabled = true;
    say("這個網址少了設定碼。請用部署時拿到的完整網址。");
  }
  run(button, async () => {
    const offer = await post("/auth/register/options", { code });
    if (!offer.ok) return say(await problemOf(offer));
    const { options } = await offer.json();
    const response = await createPasskey(options);
    if (response === null) return;
    const verified = await post("/auth/register/verify", { code, response });
    if (!verified.ok) {
      await forget(options.rp.id, response.id);
      return say(await problemOf(verified));
    }
    history.replaceState(null, "", location.pathname);
    location.assign("/account");
  });
} else if (page === "login") {
  run(document.querySelector("#login"), async () => {
    const options = await (await post("/auth/login/options")).json();
    const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(options);
    let response;
    try {
      response = (await navigator.credentials.get({ publicKey })).toJSON();
    } catch (error) {
      if (cancelled(error)) return;
      throw error;
    }
    const verified = await post("/auth/login/verify", { response });
    if (verified.status === 404) await forget(options.rpId, response.id);
    if (!verified.ok) return say(await problemOf(verified));
    location.assign(document.body.dataset.next || "/account");
  });
} else if (page === "account") {
  const { rpId, userId } = document.body.dataset;
  const ids = [...document.querySelectorAll("[data-passkey-id]")].map((li) => li.dataset.passkeyId);
  if (PublicKeyCredential.signalAllAcceptedCredentials) {
    PublicKeyCredential.signalAllAcceptedCredentials({
      rpId,
      userId,
      allAcceptedCredentialIds: ids,
    }).catch(() => {});
  }
  run(document.querySelector("#add"), async () => {
    const options = await (await post("/auth/passkeys/options")).json();
    const response = await createPasskey(options);
    if (response === null) return;
    const verified = await post("/auth/passkeys/verify", { response });
    if (!verified.ok) {
      await forget(rpId, response.id);
      return say(await problemOf(verified));
    }
    location.reload();
  });
  for (const button of document.querySelectorAll("[data-revoke]")) {
    run(button, async () => {
      const revoked = await post("/auth/passkeys/" + button.dataset.revoke, undefined, "DELETE");
      if (!revoked.ok) return say(await problemOf(revoked));
      location.reload();
    });
  }
  document.querySelector("#rename").addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = new FormData(event.target).get("name");
    const renamed = await post("/auth/account/name", { name });
    if (!renamed.ok) return say(await problemOf(renamed));
    const body = await renamed.json();
    if (PublicKeyCredential.signalCurrentUserDetails) {
      await PublicKeyCredential.signalCurrentUserDetails({
        rpId,
        userId,
        name: body.name,
        displayName: body.name,
      }).catch(() => {});
    }
    say("帳號名稱改成「" + body.name + "」。");
  });
  run(document.querySelector("#logout"), async () => {
    await post("/auth/logout");
    location.assign("/login");
  });
}
`;

/** What a page may need beyond the shared look. */
export type PageOptions = {
  readonly status?: number;
  /** Headers to add, such as the OAuth consent helpers' cookie and anti-framing headers. */
  readonly headers?: Headers;
  /**
   * Origins a form on the page may send to, besides the server's own. A form
   * whose answer redirects elsewhere needs the target here too: browsers hold
   * the redirect to `form-action`.
   */
  readonly formTargets?: readonly string[];
  /** Whether the page runs the passkey script; only the passkey pages need it. */
  readonly script?: boolean;
  /**
   * Whether the title starts with Kushi. 1Password names a new passkey after
   * the page's title rather than `rp.name`, so the pages that register one put
   * Kushi first.
   */
  readonly kushiFirst?: boolean;
};

/** A page of the server's own, in the design system's look. */
export const page = (
  title: string,
  bodyAttributes: Record<string, string>,
  content: string,
  options: PageOptions = {},
): Response => {
  const nonce = crypto.randomUUID();
  const attributes = Object.entries(bodyAttributes)
    .map(([name, value]) => ` data-${name}="${escape(value)}"`)
    .join("");
  const html = `<!doctype html>
<html lang="zh-Hant-TW">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${options.kushiFirst === true ? `Kushi – ${escape(title)}` : `${escape(title)} – Kushi`}</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body${attributes}>
<main>
${content}
<p role="status"></p>
</main>
${options.script === false ? "" : `<script type="module" nonce="${nonce}">${SCRIPT}</script>`}
</body>
</html>`;
  const headers = new Headers(options.headers);
  const own: Record<string, string> = {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      `style-src 'nonce-${nonce}'`,
      "connect-src 'self'",
      "base-uri 'none'",
      ["form-action 'self'", ...(options.formTargets ?? [])].join(" "),
      "frame-ancestors 'none'",
    ].join("; "),
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
  };
  for (const [name, value] of Object.entries(own)) headers.set(name, value);
  return new Response(html, { status: options.status ?? 200, headers });
};

const setupPage = (): Response =>
  page(
    "註冊 passkey",
    { page: "setup" },
    `<h1>註冊 passkey</h1>
<p>用這個網址為這台 Kushi 伺服器註冊一把 passkey。網址只能用一次，之後都用 passkey 登入。</p>
<p class="muted">passkey 綁定這個網域。之後換網域，要用部署精靈重新註冊。</p>
<button type="button" class="primary" id="register" data-passkey>註冊 passkey</button>`,
    { kushiFirst: true },
  );

/** Where to go after signing in: a path on this server, nothing else. */
const nextPath = (url: URL): string => {
  const next = url.searchParams.get("next") ?? "";
  return next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\")
    ? next
    : "/account";
};

const loginPage = (url: URL): Response =>
  page(
    "登入",
    { page: "login", next: nextPath(url) },
    `<h1>登入 Kushi</h1>
<p>用這台伺服器的 passkey 登入，不用輸入帳號名稱。</p>
<button type="button" class="primary" id="login" data-passkey>用 passkey 登入</button>`,
  );

const passkeyItem = (passkey: PasskeySummary, revocable: boolean): string => {
  const created = new Date(passkey.createdAt).toISOString();
  const used =
    passkey.lastUsedAt === null
      ? "還沒用來登入"
      : `上次登入 <time datetime="${new Date(passkey.lastUsedAt).toISOString()}"></time>`;
  return `<li data-passkey-id="${escape(passkey.id)}">
<div>
<div class="passkey-name">${escape(passkey.algorithmName)}${
    passkey.weak
      ? ` <span class="weak" title="用 256-bit 曲線，之後換成較強的 passkey">較弱</span>`
      : ""
  }</div>
<div class="passkey-meta">註冊於 <time datetime="${created}"></time> · ${used}</div>
</div>
<button type="button" class="danger" data-revoke="${escape(passkey.id)}"${
    revocable ? "" : ` disabled title="最後一把 passkey 不能撤銷"`
  }>撤銷</button>
</li>`;
};

const grantItem = (grant: GrantView): string => {
  const access = grant.scope.includes("write") ? "讀寫" : "唯讀";
  const used =
    grant.lastUsedAt === undefined
      ? "還沒有使用紀錄"
      : `上次使用 <time datetime="${new Date(grant.lastUsedAt).toISOString()}"></time>`;
  const where = grant.device === undefined ? "" : ` · 在 ${escape(grant.device)} 授權`;
  return `<li data-grant-id="${escape(grant.id)}">
<div>
<div class="grant-name">${escape(grant.clientName)}</div>
<div class="grant-meta">${access} · 授權於 <time datetime="${new Date(grant.createdAt).toISOString()}"></time>${where}</div>
<div class="grant-meta">${used}</div>
</div>
<button type="button" class="danger" data-revoke-grant="${escape(grant.id)}">撤銷</button>
</li>`;
};

const grantsSection = (grants: readonly GrantView[]): string =>
  `<h2>已授權的 app</h2>
${
  grants.length === 0
    ? `<p class="muted">還沒有授權任何 app。</p>`
    : `<p class="muted">這些 app 能碰你的筆記庫。撤銷之後，它要重新登入才能再用。</p>
<ul class="grants">
${grants.map(grantItem).join("\n")}
</ul>`
}`;

const base64url = (text: string): string =>
  btoa(String.fromCodePoint(...new TextEncoder().encode(text)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

/**
 * What to do once the owner can sign in: make a vault in the app, or bring
 * an existing folder in with the CLI. Shown until the account has a vault.
 */
const firstVaultSection = (origin: string): string =>
  `<h2>建立第一個筆記庫</h2>
<p>打開 <a href="/">Kushi app</a>，連到這台伺服器，就能建立第一個筆記庫。這台伺服器沒有附上 app 時，用任何一個 Kushi app 連到 <code>${escape(origin)}</code> 也一樣。</p>
<p>已經有一個筆記庫的資料夾，就用 CLI 匯入：</p>
<pre><code>kushi login ${escape(origin)}
kushi import &lt;資料夾&gt; --server ${escape(origin)} --create &lt;名稱&gt;</code></pre>`;

const accountPage = (
  account: AccountView,
  grants: readonly GrantView[],
  keys: readonly KeyView[],
  missing: ReadonlySet<string>,
  vaults: readonly VaultSummary[],
  rpId: string,
  origin: string,
): Response => {
  const firstVault = vaults.length === 0 ? firstVaultSection(origin) : undefined;
  const only = account.passkeys.length === 1;
  const anyWeak = account.passkeys.some((passkey) => passkey.weak);
  return page(
    "帳號",
    { page: "account", "rp-id": rpId, "user-id": base64url(account.id) },
    `<h1>帳號</h1>
${
  only
    ? `<p class="notice">建議再註冊一把 passkey，放在另一台裝置或另一個 passkey 管理工具裡。passkey 全部遺失時，只能用部署精靈救回。</p>`
    : ""
}
<form id="rename" class="inline">
<label>帳號名稱<input name="name" value="${escape(account.name)}" required maxlength="${MAX_NAME_LENGTH}" autocomplete="username"></label>
<button type="submit">改名</button>
</form>
<p class="muted">已經存進 passkey 管理工具的名稱不會跟著改。</p>
<h2>passkey</h2>
<ul class="passkeys">
${account.passkeys.map((passkey) => passkeyItem(passkey, !only)).join("\n")}
</ul>
${anyWeak ? `<p class="muted">標成「較弱」的 passkey 用 256-bit 曲線，之後換成較強的 passkey，再撤銷它。</p>` : ""}
<button type="button" id="add" data-passkey>新增 passkey</button>
${firstVault ?? ""}
${grantsSection(grants)}
${keysSection(keys, vaults, missing, Date.now())}
<footer><button type="button" id="logout">登出</button></footer>`,
  );
};

/** Answers the request if it is one of the pages. */
export const authPage = async (
  request: Request,
  env: Env,
  oauth: OAuthHelpers,
): Promise<Response | undefined> => {
  if (request.method !== "GET") return undefined;
  const url = new URL(request.url);
  switch (url.pathname) {
    case "/setup":
      return setupPage();
    case "/login":
      return loginPage(url);
    case "/account": {
      const account = await currentAccount(request, env);
      if (account === undefined) {
        // Signed in, the form is still filled in from the address.
        const next =
          url.search === "" ? "" : `?next=${encodeURIComponent(`/account${url.search}`)}`;
        return Response.redirect(`${url.origin}/login${next}`, 303);
      }
      const store = accounts(env);
      const vaults = await store.vaults(account.id);
      const keys = await store.integrationKeys(account.id);
      const shown = accountPage(
        await store.account(account.id),
        await accountGrants(env, oauth, account.id),
        keys,
        await keysMissingTargets(env, keys),
        vaults,
        url.hostname,
        url.origin,
      );
      return prefillKeyForm(shown, url, vaults);
    }
    default:
      return undefined;
  }
};
