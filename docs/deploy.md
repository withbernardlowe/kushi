# 部署

Kushi 部署在 Cloudflare Workers。主流程是**完整的一套**：一個 Worker 同時提供 Kushi 伺服器（Kushi Server：API、MCP、登入頁、授權頁、帳號頁、`/setup`）和 Kushi app 的靜態檔（Workers Static Assets），在同一個網域，版本永遠一致。伺服器的設計見 [ADR 0011](adr/0011-self-hosted-kushi-server-caches-on-demand-and-does-whole-vault-work.md) 與 [ADR 0012](adr/0012-passkey-only-login-with-the-server-as-its-own-oauth-server.md)；選 Workers 的理由見[前端架構研究](research/2026-12-frontend-architecture-on-cloudflare.md)第 4 節。

> Kushi 伺服器還在 [#146](https://github.com/yurenju/kushi/issues/146) 實作中。Worker（`apps/server`）、筆記庫的 Durable Object 與 PR 預覽已經就位；下面「自架 Kushi 伺服器」描述的部署精靈、登入與 API 還是目標的做法。

## 自架 Kushi 伺服器

每個人把自己的一套架在自己的 Cloudflare 帳號上，筆記庫放在自己的儲存空間。官方的 Kushi 部署也只是擁有者自己的一套，伺服器上只有擁有者一個帳號。目標方案是 Workers Paid，不為免費方案的額度做任何保護。

### 第一次部署

部署精靈一步步帶你完成：

1. 登入 Cloudflare，確認帳號是 Workers Paid；不是的話說明原因並給升級連結。
2. **問網域**：`workers.dev` 或自己的網域。passkey 綁定網域，之後換網域要重新註冊 passkey，所以要在註冊第一把之前決定。
3. 建立 KV 和 R2。
4. 部署。精靈會問「要不要同時附上 Kushi app？」，預設要。選不要時只部署伺服器，登入頁那幾頁仍然在，用官方或其他任何 Kushi app 連進來，登入流程完全相同。
5. 寫入「建立擁有者」註冊碼，印出設定網址 `/setup#<碼>`。碼放在 `#` 後面，所以不會進伺服器的 log。

打開設定網址，取帳號名稱（預設是「owner」，之後可以在帳號頁改），註冊第一把 passkey。註冊碼用過就失效，之後伺服器上沒有任何公開的註冊入口。建議接著再註冊一把 passkey，然後建立第一個筆記庫，或用 CLI 匯入既有的筆記庫。

### 救回與換網域

passkey 全部遺失時，重跑部署精靈的「救回」步驟，拿到新的一次性碼，在原本的帳號上註冊新的 passkey。能操作 Cloudflare 帳號的人永遠拿得回伺服器。

換網域也走救回流程：在新網域上註冊 passkey。token 的 issuer 跟著網域改變，所以 Kushi app、CLI、MCP client 都要重新授權。

### 升級

重跑部署精靈，或用 fork 裡的 GitHub Action 自動升級。伺服器啟動時自動執行資料庫的 migration，不必手動處理資料。伺服器在 `/.well-known` 回報 API 版本，app 和 CLI 支援目前版和前一版；伺服器太舊時，它們會明確提示「請更新你的 Kushi 伺服器」。

## kushi repo 自己的部署

- **正式版**：`kushi.<子網域>.workers.dev`。`main` 上的 check 通過後，`check.yml` 的 `deploy` job 執行 `wrangler deploy`。
- **PR 預覽版**：PR 上的 check 通過後，`preview` job 部署一份預覽，並在 PR 上留一則留言，之後每次部署都更新這則留言。從 fork 發的 PR 拿不到 secrets，會跳過這個 job。
- 兩個 job 部署前都會跑 `node scripts/verify-dist.ts`，確認 build 產物裡有 manifest、service worker 和 `version.json`，而且 JavaScript 裡沒有只給 dev 用的程式（`kushiDevEditor` 與編輯器的 snapshot 模組）。
- 畫面上的 commit 短 hash 表示部署的是哪一版。PR 預覽版顯示的是 PR head 的 hash。

### Worker 的設定

Worker 的設定在根目錄的 `wrangler.jsonc`，程式碼在 `apps/server/src/`（入口是 `index.ts`）。

- 伺服器自己回應的路徑要列在 `assets.run_worker_first`。沒列的路徑先找靜態檔，找不到時瀏覽器會拿到 `index.html`（單頁 app 的 fallback），請求根本到不了 Worker。
- 每個筆記庫一個 SQLite 的 Durable Object（`VaultObject`）。`wrangler.jsonc` 的 `migrations` 只宣告 Durable Object 的類別；資料表的 migration 在 `apps/server/src/vault/migrations.ts`，物件啟動時自動執行，只能往後加，不能改已經部署過的那幾步。
- 帳號、passkey 與登入的 session 放在另一個 SQLite 的 Durable Object（`AccountObject`，整台伺服器一個），資料表的 migration 在 `apps/server/src/auth/account-migrations.ts`。
- 註冊碼（registration code）是 Worker 的 secret：`SETUP_CODE` 是「建立擁有者」碼（`/setup#<碼>`，伺服器還沒有擁有者時能用一次），`RECOVERY_CODE` 是「救回」碼（在擁有者的帳號上加一把 passkey，用一次就失效，每次救回都寫入新的）。用 `wrangler secret put` 寫入；在本機用 `wrangler dev --env-file <檔案>` 給。
- ML-DSA 的 passkey 要 `webcrypto_modern_algorithms` 這個 compatibility flag（見 [ADR 0012](adr/0012-passkey-only-login-with-the-server-as-its-own-oauth-server.md)）。

### OAuth、API 與它們的 KV、R2

伺服器自己是 OAuth 2.1 authorization server（`@cloudflare/workers-oauth-provider`），API 在 `/api/`，只收 bearer token。

- 路徑：授權頁 `/authorize`、token endpoint `/oauth/token`、動態用戶端註冊 `/oauth/register`、metadata 在 `/.well-known/oauth-authorization-server` 與 `/.well-known/oauth-protected-resource`。Kushi app 與 CLI 的 client ID metadata document 由伺服器自己提供：`/oauth/clients/app.json`、`/oauth/clients/cli.json`。這些路徑都列在 `run_worker_first`。
- token 綁定的 resource 是請求的 origin，所以同一個 Worker 在正式網址和每個 PR 的預覽網址各自發自己的 token。
- client ID metadata document 要 `global_fetch_strictly_public` 這個 compatibility flag：元件用它從公開網路抓描述檔。
- OAuth 的狀態放在 KV（binding `OAUTH_KV`），附件放在 R2（binding `ATTACHMENTS`，以內容的 SHA-256 為 key，內容相同只存一份）。`wrangler.jsonc` 裡這兩個 binding 沒有寫 id：`wrangler deploy` 第一次部署時自動建立 KV namespace 和 R2 bucket，之後沿用同一組。所以部署用的 API token 除了 Workers，還要有 Workers KV Storage 和 Workers R2 Storage 的 Edit 權限。
- `wrangler preview` 不會自動建立資源，PR 預覽要的 KV 和 R2 得先手動建好，把 id 和 bucket 名稱寫進 `wrangler.jsonc` 的 `previews` 區塊（那裡有 TODO）。在那之前，預覽上的 OAuth 和 API 用不了。

### PR 預覽：Worker Previews

PR 預覽用 Cloudflare 的 Worker Previews（`wrangler preview --name pr-<編號>`），網址是 `pr-<編號>-kushi.<子網域>.workers.dev`。以前用的 `wrangler versions upload --preview-alias`（Version URLs）不再適用，原因有二：Version URLs 和正式版共用同一組 binding，還在審的 PR 會碰到真正的筆記庫；有 Durable Object 的 Worker 也根本產生不了 Version URL。

- Preview 不繼承正式版的任何 binding，要用的都寫在 `wrangler.jsonc` 的 `previews` 區塊。
- 每個 Preview 的 Durable Object 由 Cloudflare 自動隔離，Preview 刪掉時資料一起刪掉；但 binding 本身（`VAULT`）仍要在 `previews` 區塊再寫一次，否則預覽裡的程式拿不到它。
- KV 和 R2 在 `previews` 區塊綁一組預覽專用的資源（加入 KV、R2 的 ticket 一起建立）。這組資源和正式版分開，但所有 PR 的預覽共用同一組。
- Preview 數量有上限（Workers Paid 每個 Worker 500 個），超過時 Cloudflare 自動刪掉最舊的；PR 關閉時不另外清。
- 預覽用的註冊碼由 CI 的 secret 設定：GitHub secrets `PREVIEW_SETUP_CODE`、`PREVIEW_RECOVERY_CODE` 經 `wrangler preview --secrets-file` 成為 Preview 的 `SETUP_CODE`、`RECOVERY_CODE`。agent 可以在預覽網址上打開 `/setup#<碼>`，用 Playwright 的軟體 authenticator（`context.credentials`）註冊 passkey、登入、操作。同一個 PR 的 Preview 共用 Durable Object，所以「建立擁有者」碼在一個 PR 上只能用一次，之後用「救回」碼（也只能用一次）。

預覽環境是 kushi repo 自己的 CI 設定，自架的人不需要。

## 新版本怎麼送到使用者手上

Kushi 是 PWA，service worker 會把整個 app 存在本機，所以部署之後，已經打開過的裝置不會馬上換版。換版的方式（見 issue #34）：

- **開啟或重新整理時**：載入時瀏覽器會檢查有沒有新版，有的話在背景下載，下載完自動重新載入一次。所以畫面會先是舊版，幾秒後自己跳成新版，重新整理一次就夠了。
- **使用中**：app 切回前景時、開著時每小時會檢查一次。找到新版時，畫面底部出現「有新版本」和「更新」按鈕，按了才換，不會在打字時突然重整。
- build 時會輸出 `version.json`，內容是完整的 commit。app 用不經過快取的請求讀它，所以就算 service worker 卡住，也知道自己是不是舊版。

### 手機上怎麼確認與強制更新

1. 點右下角的 commit hash，打開版本面板。面板會馬上檢查一次，顯示「目前版本」和「最新版」：「已是最新」代表不用做什麼；「下載中…」代表新版還在下載，稍等一下就會出現更新提示。
2. 如果一直卡在舊版，按「強制重設」再按「清除並重新載入」。這會解除 service worker、清掉 Kushi 的快取再重新載入；localStorage 和 IndexedDB 裡的資料（例如深淺色設定）不受影響。
3. 連強制重設都失敗時，才到瀏覽器設定裡刪除這個網站的資料（iOS：設定 → App → Safari → 進階 → 網站資料；Android Chrome：網址列左邊的圖示 → 網站設定 → 刪除資料）。這會連本機資料一起刪掉。

## CI 的第一次設定、換帳號、輪替 token

這是 kushi repo 的 CI 部署用的設定，和上面自架伺服器的部署精靈是兩回事。執行設定精靈（wizard）。它會一步步帶你登入 Cloudflare、建立 API token、把 `CLOUDFLARE_API_TOKEN` 和 `CLOUDFLARE_ACCOUNT_ID` 存成 GitHub secrets，最後觸發一次部署並打開網址確認：

```bash
scripts/setup-cloudflare.sh
```

需要先安裝並登入 `gh`（`gh auth login`）。

API token 的權限在 Developer Platform 底下的 Workers（舊版介面的 Workers Scripts: Edit 已標為 Legacy），另加 Account Settings: Read，範圍只限 Kushi 用的帳號。Workers 這一項分兩個階段：

- **第一次部署用 Admin**：Cloudflare 規定建立新 Worker 要 Workers Admin，Editor 會在上傳資源時被擋（`No access to the specified resource`）。帳號裡還沒有 `kushi` 這個 Worker 時，PR 預覽也會失敗（`You cannot upload a new version of a Worker that does not yet exist`），要先等 `main` 部署過一次。
- **之後降回 Editor**：Worker 建好後，把 token 改成 Editor，範圍只限 `kushi` 這個 Worker。`wrangler deploy` 已用 Editor 實測過；`wrangler preview` 還沒，改用 Worker Previews 之後要重新確認 Editor 夠不夠。

wizard 會先問 Worker 存不存在：換 token 時直接給 Editor；新帳號先給 Admin，部署完再提醒你降回。

## 不做的事

- Cloudflare Access：登入只用 passkey，伺服器自己當 OAuth authorization server（[ADR 0012](adr/0012-passkey-only-login-with-the-server-as-its-own-oauth-server.md)）。
- 免費方案的額度保護。
