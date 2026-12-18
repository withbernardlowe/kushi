// The server's own pages for passkeys: /setup, /login and /account. Plain
// HTML from the Worker with a small inline script, so they work without the
// app's static files (a server deployed without the app has them too).
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { Env } from "../env.ts";
import { accountGrants, type GrantView } from "../oauth/grants.ts";
import { type AccountView, MAX_NAME_LENGTH, type PasskeySummary } from "./account-object.ts";
import { accounts, currentAccount } from "./session.ts";
import type { VaultSummary } from "@kushi/core/sync/http-server-vault.ts";
import type { Listing } from "@kushi/core/sync/protocol.ts";
import type { Ability, Reach } from "../access/access.ts";
import { isExpired, type KeyView } from "../access/integration-keys.ts";
import { unreachable } from "@kushi/core/lib/result/index.ts";

/** `text` safe inside HTML text and attribute values. */
export const escape = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

// The design system's tokens (apps/web/src/app/styles/tokens.css) these
// pages use, copied: the server cannot reach the app's built CSS.
const STYLE = `
:root {
  color-scheme: light dark;
  --paper: light-dark(#f6f5f2, #17181b);
  --paper-raised: light-dark(#ffffff, #24262b);
  --label: light-dark(#e3e1dc, #2a2c31);
  --ink: light-dark(#2b2a27, #dedcd7);
  --ink-quote: light-dark(#5c5a56, #b5b3ae);
  --ink-muted: light-dark(#7d7a75, #8d8b86);
  --line: light-dark(#e0ddd8, #2a2c31);
  --line-strong: light-dark(#c9c6c0, #44464c);
  --focus-ring: light-dark(#2f6fb0, #6fa3d8);
  --warn: light-dark(#8a5a00, #e0b45c);
  --warn-soft: light-dark(#f6ead2, #33291a);
  --danger: light-dark(#a3332a, #ef8f83);
  --font-sans: "IBM Plex Sans", "Noto Sans TC", sans-serif;
  --font-mono: "IBM Plex Mono", "Noto Sans TC", monospace;
  --ui-body: 400 13px/20px var(--font-sans);
  --ui-section: 400 12px/16px var(--font-sans);
  --note-body: 300 17px/1.8 var(--font-sans);
  --note-h1: 600 25.5px/1.4 var(--font-sans);
  --note-h2: 600 20.4px/1.4 var(--font-sans);
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--paper);
  color: var(--ink);
  font: var(--note-body);
  text-autospace: normal;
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
// Integration keys need no passkey either.
for (const button of document.querySelectorAll("[data-revoke-key]")) {
  run(button, async () => {
    const revoked = await post("/auth/integration-keys/" + button.dataset.revokeKey, undefined, "DELETE");
    if (!revoked.ok) return say(await problemOf(revoked));
    location.reload();
  });
}
for (const button of document.querySelectorAll("[data-rename-key]")) {
  const item = button.closest("li");
  const form = item.querySelector("[data-rename-form]");
  const input = form.querySelector("[name=name]");
  const name = item.querySelector(".key-name");
  const close = () => {
    form.hidden = true;
    name.hidden = false;
    button.disabled = false;
    button.focus();
  };
  button.addEventListener("click", () => {
    form.hidden = false;
    name.hidden = true;
    button.disabled = true;
    input.select();
  });
  form.querySelector("[data-rename-cancel]").addEventListener("click", () => {
    form.reset();
    close();
  });
  form.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    form.reset();
    close();
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    say("");
    const renamed = await post("/auth/integration-keys/" + button.dataset.renameKey, { name: input.value }, "PATCH");
    if (!renamed.ok) return say(await problemOf(renamed));
    const key = await renamed.json();
    name.textContent = key.name;
    input.defaultValue = key.name;
    close();
    say("金鑰改名為「" + key.name + "」。");
  });
}
/** A day from a date input ("2026-12-31") as a local date. */
const localDay = (value) => {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
};
const keyForm = document.querySelector("#create-key");
if (keyForm) {
  const expiresOn = keyForm.querySelector("[name=expires-on]");
  const today = new Date();
  expiresOn.min = [today.getFullYear(), today.getMonth() + 1, today.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");
  for (const radio of keyForm.querySelectorAll("[name=expiry]")) {
    radio.addEventListener("change", () => {
      const onDay = keyForm.querySelector("[name=expiry]:checked").value === "day";
      expiresOn.disabled = !onDay;
      expiresOn.required = onDay;
      if (onDay) expiresOn.focus();
    });
  }
  const allVaults = keyForm.querySelector("[name=all-vaults]");
  const vaultBoxes = [...keyForm.querySelectorAll("[name=vault]")];
  const reaches = [...keyForm.querySelectorAll("[name=reach]")];
  const reachHint = keyForm.querySelector("#reach-hint");
  const pathField = keyForm.querySelector(".path-field");
  const pathInput = keyForm.querySelector("[name=path]");
  const pathHint = keyForm.querySelector("#path-hint");
  const suggestions = keyForm.querySelector("#key-paths");
  const reachOf = () => reaches.find((radio) => radio.checked)?.value ?? "vault";
  const ticked = () => vaultBoxes.filter((box) => box.checked);
  // A vault's folders and files, fetched once, for the path's suggestions.
  const listings = new Map();
  const entriesOf = (vault) => {
    if (!listings.has(vault)) {
      listings.set(
        vault,
        fetch("/auth/vaults/" + encodeURIComponent(vault) + "/paths")
          .then((response) => (response.ok ? response.json() : { entries: [] }))
          .then((body) => body.entries),
      );
    }
    return listings.get(vault);
  };
  const suggest = async () => {
    const reach = reachOf();
    const [vault] = ticked();
    if (reach === "vault" || vault === undefined) return;
    const kind = reach === "folder" ? "folder" : "file";
    const entries = (await entriesOf(vault.value)).filter((entry) => entry.kind === kind);
    if (reachOf() !== reach || ticked()[0] !== vault) return;
    suggestions.replaceChildren(
      ...entries.map((entry) => Object.assign(document.createElement("option"), { value: entry.path })),
    );
  };
  // Narrowing to a folder or a file needs exactly one vault.
  const update = () => {
    for (const box of vaultBoxes) box.disabled = allVaults.checked;
    const count = allVaults.checked ? Infinity : ticked().length;
    const narrow = count === 1;
    for (const radio of reaches) radio.disabled = radio.value !== "vault" && !narrow;
    if (!narrow) reaches[0].checked = true;
    reachHint.textContent = allVaults.checked
      ? "選了全部筆記庫，範圍就是每個筆記庫的全部。要縮小到目錄或檔案，只勾一個筆記庫。"
      : count > 1
        ? "勾了 " + count + " 個筆記庫，範圍就是這些筆記庫的全部。要縮小到目錄或檔案，只勾一個筆記庫。"
        : "只勾一個筆記庫時，才能縮小到目錄或單一檔案。";
    const reach = reachOf();
    pathField.hidden = reach === "vault";
    pathInput.required = reach !== "vault";
    pathInput.setAttribute("aria-label", reach === "folder" ? "目錄路徑" : "檔案路徑");
    pathInput.placeholder = reach === "folder" ? "例如 00-inbox" : "例如 00-inbox/pebble.md";
    pathHint.textContent =
      reach === "folder"
        ? "輸入時會列出筆記庫裡相符的目錄。金鑰碰得到這個目錄底下所有層的檔案。"
        : "輸入時會列出筆記庫裡相符的路徑。檔案還不存在也可以，第一次追加時建立。";
    void suggest();
  };
  keyForm.addEventListener("change", update);
  update();
  keyForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    say("");
    const form = new FormData(keyForm);
    const all = form.get("all-vaults") !== null;
    const vaults = all ? "all" : form.getAll("vault");
    const abilities = form.getAll("ability");
    const reach = reachOf();
    const path = String(form.get("path") ?? "").trim();
    if (vaults.length === 0) return say("至少勾一個筆記庫。");
    if (abilities.length === 0) return say("至少勾一種能力。");
    // A key works through the whole of the day picked: until the next one starts here.
    const day = form.get("expiry") === "day" ? localDay(form.get("expires-on")) : null;
    const expiresAt =
      day === null ? null : new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
    const created = await post("/auth/integration-keys", {
      name: form.get("name"),
      vaults,
      abilities,
      expiresAt,
      reach,
      ...(reach === "vault" ? {} : { path }),
    });
    if (!created.ok) return say(await problemOf(created));
    const key = await created.json();
    const names = ticked().map((box) => box.dataset.name).join("、");
    const where = all
      ? "全部筆記庫"
      : reach === "vault"
        ? names + " · 整個筆記庫"
        : names + " › " + path + (reach === "folder" ? "/" : "");
    const can =
      abilities.length === 1 && abilities[0] === "append"
        ? "只能追加"
        : abilities.map((ability) => ({ read: "讀取", append: "追加", write: "寫入" })[ability]).join("、");
    const shown = document.querySelector("#key-created");
    shown.querySelector("[data-key-name]").textContent = "已建立「" + key.name + "」";
    shown.querySelector("[data-key]").textContent = key.key;
    const expiry =
      day === null ? "永不過期" : day.toLocaleDateString(undefined, { dateStyle: "medium" }) + " 到期";
    shown.querySelector("[data-key-summary]").textContent = where + " · " + can + " · " + expiry;
    keyForm.hidden = true;
    shown.hidden = false;
    shown.querySelector("[data-copy-key]").focus();
  });
  const shown = document.querySelector("#key-created");
  run(shown.querySelector("[data-copy-key]"), async () => {
    await navigator.clipboard.writeText(shown.querySelector("[data-key]").textContent);
    say("已複製金鑰。");
  });
  shown.querySelector("[data-key-saved]").addEventListener("click", () => location.reload());
}
if (!supported()) {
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

const ABILITY_NAMES: Record<Ability, string> = { read: "讀取", append: "追加", write: "寫入" };

/** Where a key reaches, in words: the vaults' names, or all of them. */
const reachText = (reach: Reach, vaults: readonly VaultSummary[]): string => {
  const nameOf = (id: string): string =>
    escape(vaults.find((vault) => vault.id === id)?.name ?? "已刪除的筆記庫");
  switch (reach._tag) {
    case "Vaults":
      return reach.vaults === "all"
        ? "全部筆記庫"
        : `${reach.vaults.map(nameOf).join("、")} · 整個筆記庫`;
    case "Folder":
      return `${nameOf(reach.vault)} › <code>${escape(reach.path)}/</code>`;
    case "File":
      return `${nameOf(reach.vault)} › <code>${escape(reach.path)}</code>`;
    default:
      return unreachable(reach);
  }
};

/**
 * The last day a key works, for the page's script to write in the owner's
 * time zone. A key expires at the end of the day picked, so the day is the
 * one just before that moment.
 */
const lastDay = (expiresAt: number): string =>
  `<time data-day datetime="${new Date(expiresAt - 1).toISOString()}"></time>`;

/** What a key may do, in words; "只能追加" for the relay's kind of key. */
const abilitiesText = (abilities: readonly Ability[]): string =>
  abilities.length === 1 && abilities[0] === "append"
    ? "只能追加"
    : abilities.map((ability) => ABILITY_NAMES[ability]).join("、");

/**
 * Why a key whose folder or file is not in its vault reaches nothing, or
 * not yet: a file it may append to or write is made the first time.
 */
const missingText = (key: KeyView): string | undefined => {
  switch (key.reach._tag) {
    case "Vaults":
      return undefined;
    case "Folder":
      return `<div class="key-meta warn">這個目錄已經不在了，金鑰碰不到任何檔案。</div>`;
    case "File":
      return key.abilities.some((ability) => ability !== "read")
        ? `<div class="key-meta">這個檔案還不存在，第一次追加或寫入時建立。</div>`
        : `<div class="key-meta warn">這個檔案已經不在了，金鑰碰不到任何檔案。</div>`;
    default:
      return unreachable(key.reach);
  }
};

const keyItem = (
  key: KeyView,
  vaults: readonly VaultSummary[],
  missing: boolean,
  now: number,
): string => {
  const used =
    key.lastUsedAt === null
      ? "還沒用過"
      : `上次使用 <time datetime="${new Date(key.lastUsedAt).toISOString()}"></time>`;
  const expired = isExpired(key, now);
  const expiry = key.expiresAt === null ? "永不過期" : `${lastDay(key.expiresAt)} 到期`;
  return `<li data-key-id="${escape(key.id)}">
<div>
<div class="key-name">${escape(key.name)}</div>
<form class="inline key-rename" data-rename-form hidden>
<input name="name" value="${escape(key.name)}" required maxlength="${MAX_NAME_LENGTH}" aria-label="新名稱">
<button type="submit" class="primary">儲存</button>
<button type="button" data-rename-cancel>取消</button>
</form>
<div class="key-meta">${reachText(key.reach, vaults)} · ${abilitiesText(key.abilities)}${expired ? "" : ` · ${expiry}`}</div>
<div class="key-meta">建立於 <time datetime="${new Date(key.createdAt).toISOString()}"></time> · ${used}</div>
${expired && key.expiresAt !== null ? `<div class="key-meta warn">${lastDay(key.expiresAt)} 已到期，這把金鑰不能再用。</div>` : ""}
${missing ? (missingText(key) ?? "") : ""}
</div>
<div class="key-actions">
<button type="button" data-rename-key="${escape(key.id)}">改名</button>
<button type="button" class="danger" data-revoke-key="${escape(key.id)}">撤銷</button>
</div>
</li>`;
};

/**
 * The keys whose folder or file is not in their vault, by ID: they reach
 * nothing, or a file not made yet.
 */
const keysMissingTargets = async (
  env: Env,
  keys: readonly KeyView[],
): Promise<ReadonlySet<string>> => {
  const listings = new Map<string, Promise<Listing>>();
  const listing = (vault: string): Promise<Listing> => {
    const known = listings.get(vault);
    if (known !== undefined) return known;
    const listed = env.VAULT.get(env.VAULT.idFromName(vault)).list();
    listings.set(vault, listed);
    return listed;
  };
  const missing = new Set<string>();
  for (const key of keys) {
    const reach = key.reach;
    if (reach._tag === "Vaults") continue;
    const kind = reach._tag === "Folder" ? "folder" : "file";
    const { entries } = await listing(reach.vault);
    if (!entries.some((entry) => entry.path === reach.path && entry.kind === kind)) {
      missing.add(key.id);
    }
  }
  return missing;
};

/**
 * Integration keys (整合金鑰): the list, the form that creates one, and the
 * panel that shows a new key once, which the page's script fills in.
 */
const keysSection = (
  keys: readonly KeyView[],
  vaults: readonly VaultSummary[],
  missing: ReadonlySet<string>,
  now: number,
): string =>
  `<h2>整合金鑰</h2>
<p class="muted">給 webhook、自動化這類不會登入的服務用。每把金鑰只能碰你指定的範圍、做你勾選的事，可以隨時撤銷。建立之後只能改名稱；要改範圍、能力或期限，就撤銷再建一把。</p>
${
  keys.length === 0
    ? ""
    : `<ul class="keys">
${keys.map((key) => keyItem(key, vaults, missing.has(key.id), now)).join("\n")}
</ul>`
}
<form id="create-key" class="card">
<div class="card-title">建立整合金鑰</div>
<label>名稱<input name="name" required maxlength="${MAX_NAME_LENGTH}" placeholder="例如 Pebble relay"></label>
<fieldset>
<legend>筆記庫</legend>
${vaults
  .map(
    (vault) =>
      `<label class="choice"><input type="checkbox" name="vault" value="${escape(vault.id)}" data-name="${escape(vault.name)}">${escape(vault.name)}</label>`,
  )
  .join("\n")}
<label class="choice"><input type="checkbox" name="all-vaults">全部筆記庫，包括之後新增的</label>
</fieldset>
<fieldset aria-describedby="reach-hint">
<legend>範圍</legend>
<label class="choice"><input type="radio" name="reach" value="vault" checked>整個筆記庫</label>
<label class="choice"><input type="radio" name="reach" value="folder">一個目錄和底下的檔案</label>
<label class="choice"><input type="radio" name="reach" value="file">單一檔案</label>
<div class="path-field" hidden>
<input name="path" list="key-paths" autocomplete="off" spellcheck="false" aria-describedby="path-hint">
<datalist id="key-paths"></datalist>
<p class="hint" id="path-hint"></p>
</div>
<p class="hint" id="reach-hint">只勾一個筆記庫時，才能縮小到目錄或單一檔案。</p>
</fieldset>
<fieldset>
<legend>能做什麼</legend>
<label class="choice"><input type="checkbox" name="ability" value="read">讀取</label>
<label class="choice"><input type="checkbox" name="ability" value="append">追加到標題底下</label>
<label class="choice"><input type="checkbox" name="ability" value="write">寫入（覆寫、建立、刪除）</label>
</fieldset>
<fieldset>
<legend>期限</legend>
<label class="choice"><input type="radio" name="expiry" value="never" checked>永不過期，撤銷才失效</label>
<label class="choice"><input type="radio" name="expiry" value="day">到某一天為止</label>
<div class="nested"><input type="date" name="expires-on" aria-label="最後一天" disabled></div>
</fieldset>
<div class="actions"><button type="submit" class="primary">建立金鑰</button></div>
</form>
<div id="key-created" class="notice" hidden>
<p class="card-title" data-key-name></p>
<p>這是唯一一次看得到完整金鑰。離開這頁之後，Kushi 也拿不出來；弄丟了就撤銷，再建一把新的。</p>
<div class="key-shown"><code data-key></code><button type="button" class="primary" data-copy-key>複製</button></div>
<p class="muted" data-key-summary></p>
<p class="muted">呼叫時帶在 header：<code>Authorization: Bearer kushi_ik_…</code></p>
<button type="button" data-key-saved>我已經存好了</button>
</div>`;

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

/**
 * The account page with the form for a new integration key filled in from
 * its address, `?vault=…&reach=file|folder&path=…`, as the app's file tree
 * opens it (為這個檔案建立整合金鑰…): the vault ticked, the reach and path
 * set, and focus, so the page too, on the key's name, the one thing left.
 * The page's script then shows the path field as for any reach. A vault
 * that is not the account's fills in nothing.
 */
const prefillKeyForm = (
  response: Response,
  url: URL,
  vaults: readonly VaultSummary[],
): Response => {
  const vault = url.searchParams.get("vault");
  if (vault === null || !vaults.some((each) => each.id === vault)) return response;
  const reach = url.searchParams.get("reach");
  const path = url.searchParams.get("path") ?? "";
  const narrowed = (reach === "file" || reach === "folder") && path !== "";
  const rewriter = new HTMLRewriter()
    .on('#create-key input[name="name"]', {
      element: (input) => {
        input.setAttribute("autofocus", "");
      },
    })
    .on('#create-key input[name="vault"]', {
      element: (input) => {
        if (input.getAttribute("value") === vault) input.setAttribute("checked", "");
      },
    });
  if (!narrowed) return rewriter.transform(response);
  return rewriter
    .on('#create-key input[name="reach"]', {
      element: (input) => {
        if (input.getAttribute("value") === reach) input.setAttribute("checked", "");
        else input.removeAttribute("checked");
      },
    })
    .on('#create-key input[name="path"]', {
      element: (input) => {
        // The rewriter escapes only the quote: an `&` would read as a character reference.
        input.setAttribute("value", escape(path));
      },
    })
    .transform(response);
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
