// The OAuth consent page at /authorize: a signed-in user lets a client
// (the Kushi app, the CLI, an MCP client) reach some or all of their vaults,
// read-only or read-write. The OAuth provider's consent helpers bind the form
// to this browser, use it once, and forbid framing.
import {
  AuthorizationError,
  CimdFetchError,
  type AuthRequest,
  type ConsentDescription,
  type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";
import { fromPromise, panic, type Result } from "@kushi/core/lib/result/index.ts";
import type { VaultSummary } from "@kushi/core/sync/http-server-vault.ts";
import type { Env } from "../env.ts";
import { escape } from "../auth/html.ts";
import { page } from "../auth/pages.ts";
import { accounts, currentAccount } from "../auth/session.ts";
import type { GrantProps, Scope } from "./grant.ts";
import { deviceOf, type GrantMetadata } from "./grants.ts";

/** The provider's own errors are expected; anything else is a defect or an outage. */
const expected = (cause: unknown): AuthorizationError | CimdFetchError =>
  cause instanceof AuthorizationError || cause instanceof CimdFetchError
    ? cause
    : panic("The OAuth provider failed unexpectedly.", cause);

const attempt = async <T>(
  call: () => Promise<T>,
): Promise<Result<T, AuthorizationError | CimdFetchError>> => fromPromise(call, expected);

const problemPage = (title: string, message: string): Response =>
  page(
    title,
    { page: "consent-error" },
    `<h1>${escape(title)}</h1>
<p>${escape(message)}</p>`,
    { status: 400, script: false },
  );

/** What a failed authorization request shows: back to the client when that is safe, else here. */
const failure = (error: AuthorizationError | CimdFetchError): Response => {
  if (error instanceof AuthorizationError && error.redirectTo !== undefined) {
    return Response.redirect(error.redirectTo, 302);
  }
  if (error instanceof AuthorizationError) {
    return problemPage("無法授權", `這個授權要求有問題：${error.description}`);
  }
  // The page cannot say why (the document's host is not the user's to fix),
  // so the Worker's logs do: the URL and the fetch or validation failure.
  // oxlint-disable-next-line eslint/no-console -- the only trace of this failure
  console.error(error.message);
  return problemPage("無法授權", "讀不到這個 app 的描述檔，無法確認它是誰。請稍後再試。");
};

const vaultChoices = (vaults: readonly VaultSummary[]): string =>
  vaults.length === 0
    ? ""
    : `<label class="choice"><input type="radio" name="vaults" value="chosen"> 只有勾選的筆記庫</label>
${vaults
  .map(
    (vault) =>
      `<label class="choice nested"><input type="checkbox" name="vault" value="${escape(vault.id)}"> ${escape(vault.name)}</label>`,
  )
  .join("\n")}`;

const consentPage = (
  details: ConsentDescription,
  handle: string,
  vaults: readonly VaultSummary[],
  headers: Headers,
): Response => {
  const name = escape(details.clientName);
  const origin =
    details.clientDomain === undefined
      ? "這個 app 自己註冊，名稱沒有經過驗證。"
      : `由 <strong>${escape(details.clientDomain)}</strong> 提供。`;
  // A client that asks only for `read` gets read-only by default.
  const wantsWrite = details.scope.length === 0 || details.scope.includes("write");
  return page(
    `授權 ${details.clientName}`,
    { page: "consent" },
    `<h1>讓 ${name} 使用你的筆記庫？</h1>
<p>${origin}授權之後，存取權會送到 <strong>${escape(details.redirectHost)}</strong>。</p>
${
  details.redirectIsLoopback
    ? `<p class="notice">存取權會送到你電腦上的程式。只有在你剛剛從那個程式開始登入時才繼續。</p>`
    : ""
}
<form method="post">
<input type="hidden" name="handle" value="${escape(handle)}">
<fieldset>
<legend>筆記庫</legend>
<label class="choice"><input type="radio" name="vaults" value="all" checked> 全部筆記庫，包括之後建立的</label>
${vaultChoices(vaults)}
</fieldset>
<fieldset>
<legend>權限</legend>
<label class="choice"><input type="radio" name="access" value="write"${wantsWrite ? " checked" : ""}> 讀寫</label>
<label class="choice"><input type="radio" name="access" value="read"${wantsWrite ? "" : " checked"}> 唯讀</label>
</fieldset>
<div class="actions">
<button type="submit" class="primary" name="decision" value="approve">允許</button>
<button type="submit" name="decision" value="deny">拒絕</button>
</div>
</form>`,
    {
      headers,
      script: false,
      // Approving or declining redirects to the client.
      formTargets: [new URL(details.redirectUri).origin],
    },
  );
};

/** The /login URL that comes back to this request once signed in. */
const signInFirst = (url: URL): Response =>
  Response.redirect(
    `${url.origin}/login?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`,
    303,
  );

const showConsent = async (request: Request, env: Env, oauth: OAuthHelpers): Promise<Response> => {
  const parsed = await attempt(() => oauth.parseAuthRequest(request));
  if (parsed._tag === "Err") return failure(parsed.error);
  const account = await currentAccount(request, env);
  if (account === undefined) return signInFirst(new URL(request.url));
  // Described first: a lookup that fails leaves nothing behind in KV.
  const details = await attempt(() => oauth.describeConsent(parsed.value));
  if (details._tag === "Err") return failure(details.error);
  const consent = await oauth.beginConsent(parsed.value);
  const vaults = await accounts(env).vaults(account.id);
  return consentPage(details.value, consent.handle, vaults, consent.headers);
};

const expired = (): Response =>
  problemPage(
    "授權頁已經失效",
    "這一頁已經用過、超過十分鐘，或不是在這個瀏覽器打開的。請回到 app 重新登入。",
  );

/** What the user chose, or undefined when the form does not make sense. */
const choice = (
  form: FormData,
  owned: readonly VaultSummary[],
): { scope: Scope[]; props: GrantProps } | undefined => {
  const scope: Scope[] = form.get("access") === "write" ? ["read", "write"] : ["read"];
  if (form.get("vaults") === "all") return { scope, props: { vaults: "all" } };
  const chosen = form.getAll("vault").filter((id) => typeof id === "string");
  if (chosen.length === 0) return undefined;
  if (!chosen.every((id) => owned.some((vault) => vault.id === id))) return undefined;
  return { scope, props: { vaults: chosen } };
};

const answerConsent = async (
  request: Request,
  env: Env,
  oauth: OAuthHelpers,
): Promise<Response> => {
  const account = await currentAccount(request, env);
  if (account === undefined) return expired();
  const read = await fromPromise(
    () => request.formData(),
    () => undefined,
  );
  if (read._tag === "Err") {
    return problemPage("看不懂這個回答", "授權頁送回來的不是表單。請回到 app 重新登入一次。");
  }
  const form = read.value;
  const handle = form.get("handle");
  if (typeof handle !== "string") return expired();

  if (form.get("decision") !== "approve") {
    const denied = await attempt(() => oauth.denyConsent(request, handle));
    if (denied._tag === "Err") return expired();
    denied.value.headers.set("Location", denied.value.redirectTo);
    return new Response(null, { status: 302, headers: denied.value.headers });
  }

  const chosen = choice(form, await accounts(env).vaults(account.id));
  if (chosen === undefined) {
    return problemPage("沒有選擇筆記庫", "請至少勾選一個筆記庫，再回到 app 重新登入一次。");
  }
  const approved = await attempt(() =>
    oauth.approveConsent(request, handle, { scope: chosen.scope }),
  );
  if (approved._tag === "Err") return expired();
  const described = await attempt(() => oauth.describeConsent(approved.value.request));
  const device = deviceOf(request.headers.get("User-Agent"));
  const metadata: GrantMetadata = {
    clientName:
      described._tag === "Ok" ? described.value.clientName : approved.value.request.clientId,
    ...(device === undefined ? {} : { device }),
  };
  const completed = await attempt(() =>
    oauth.completeAuthorization({
      request: approved.value.request satisfies AuthRequest,
      userId: account.id,
      metadata,
      scope: approved.value.request.scope,
      props: chosen.props,
    }),
  );
  if (completed._tag === "Err") return expired();
  approved.value.headers.set("Location", completed.value.redirectTo);
  return new Response(null, { status: 302, headers: approved.value.headers });
};

/** Answers /authorize: shows the consent page, or takes its answer. */
export const authorizePage = async (
  request: Request,
  env: Env,
  oauth: OAuthHelpers,
): Promise<Response | undefined> => {
  if (new URL(request.url).pathname !== "/authorize") return undefined;
  if (request.method === "GET") return showConsent(request, env, oauth);
  if (request.method === "POST") return answerConsent(request, env, oauth);
  return new Response(null, { status: 405, headers: { Allow: "GET, POST" } });
};
