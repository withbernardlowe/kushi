# 部署

Kushi 部署在 Cloudflare Workers。主流程是**完整的一套**：一個 Worker 同時提供 Kushi 伺服器（Kushi Server：API、MCP、登入頁、授權頁、帳號頁、`/setup`）和 Kushi app 的靜態檔（Workers Static Assets），在同一個網域，版本永遠一致。伺服器的設計見 [ADR 0011](adr/0011-self-hosted-kushi-server-caches-on-demand-and-does-whole-vault-work.md) 與 [ADR 0012](adr/0012-passkey-only-login-with-the-server-as-its-own-oauth-server.md)；選 Workers 的理由見[前端架構研究](research/2026-12-frontend-architecture-on-cloudflare.md)第 4 節。

> Kushi 伺服器（[#146](https://github.com/yurenju/kushi/issues/146)）的伺服器、部署精靈、passkey 登入、OAuth 與 API、MCP 都已經實作，下面描述的就是現在的做法。還沒完成的是 kushi repo 自己的那一套：PR 預覽用的 KV 與 R2 還沒建立（見下面「PR 預覽：Worker Previews」），也還沒在真的 Cloudflare 帳號上從頭跑過一次部署精靈驗證。

## 自架 Kushi 伺服器

每個人把自己的一套架在自己的 Cloudflare 帳號上，筆記庫放在自己的儲存空間。官方的 Kushi 部署也只是擁有者自己的一套，伺服器上只有擁有者一個帳號。目標方案是 Workers Paid，不為免費方案的額度做任何保護。

### 第一次部署

先 fork（或 clone）kushi repo，裝好 Node 24 與 pnpm（`corepack enable pnpm`），在 repo 根目錄執行部署精靈（deploy wizard）：

```bash
scripts/deploy-kushi.sh
```

它一步步帶你完成：

1. **登入 Cloudflare，確認方案**：沒登入時執行 `wrangler login`；有多個帳號時問要用哪一個。接著確認帳號是 Workers Paid，不是的話說明原因並打開升級頁面。wrangler 的登入不一定有讀取帳單的權限，讀不到方案時精靈會請你自己確認。
2. **問網域**：直接按 Enter 用 `<Worker 名稱>.<子網域>.workers.dev`，或輸入自己的網域（要已經加進同一個 Cloudflare 帳號）。passkey 綁定網域（RP ID），精靈會提醒之後換網域要重新註冊 passkey。用自己的網域時，Worker 只掛在那個網域上（以 Custom Domain 的方式），不開 workers.dev 網址，passkey 只有一個網域。
3. **問「要不要同時附上 Kushi app？」**，預設要。選不要時只部署伺服器，登入頁那幾頁仍然在，用官方或其他任何 Kushi app 連進來，登入流程完全相同；app 的路徑則回 404。
4. **建立 KV 和 R2**：精靈讀 `wrangler.jsonc` 裡的 `kv_namespaces` 與 `r2_buckets`，每個 binding 在你的帳號建立一個 `<Worker 名稱>-<binding 名稱>` 的 KV namespace 或 R2 bucket（例如 `kushi-oauth-kv`、`kushi-attachments`，和 wrangler 自動建立資源時取的名字一樣）。已經存在的就直接沿用，所以重跑不會重複建立。
5. **部署**：附上 app 時先 build app，再用 `wrangler deploy` 部署。
6. **寫入「建立擁有者」註冊碼**（`SETUP_CODE`），印出設定網址 `/setup#<碼>`。碼放在 `#` 後面，所以不會進伺服器的 log。

打開設定網址，取帳號名稱（預設是「owner」，之後可以在帳號頁改），註冊第一把 passkey。註冊碼用過就失效，之後伺服器上沒有任何公開的註冊入口。建議接著再註冊一把 passkey，然後建立第一個筆記庫，既有的筆記庫就把目錄拖到側欄匯入。

精靈把你的回答存在 repo 根目錄的 `kushi.deploy.json`：帳號 ID、Worker 名稱、網域、要不要附上 app、建立的 KV 與 R2，以及伺服器的網址。裡面沒有任何秘密。每次部署時，精靈用 `wrangler.jsonc` 加上這份檔案產生 `wrangler.self-host.json`（不進 git）再部署，所以升級時 `wrangler.jsonc` 新增的 binding 和 migration 會自動帶上，不必改 `wrangler.jsonc`，sync fork 時也不會衝突。精靈的判斷寫在 `scripts/self-host/self-host.ts`，有自己的測試；`scripts/deploy-kushi.sh` 只負責發問和執行 wrangler。

### 救回與換網域

passkey 全部遺失時，在當初部署的那份 repo 裡執行：

```bash
scripts/deploy-kushi.sh recover
```

它寫入新的「救回」碼（`RECOVERY_CODE`），印出 `/setup#<碼>`，在原本的帳號上註冊新的 passkey。救回碼用一次就失效，每次救回都要重跑一次拿新的碼。能操作 Cloudflare 帳號的人永遠拿得回伺服器。

換網域：重跑 `scripts/deploy-kushi.sh`，在網域那一步輸入新網域。精靈會警告舊網域上的 passkey 在新網域不能用，部署後直接寫入救回碼，讓你在新網域上註冊 passkey。token 的 issuer 跟著網域改變，所以 Kushi app、MCP client 都要重新授權。

### 升級

兩種方式，都會在伺服器啟動時自動執行資料庫的 migration，不必手動處理資料：

- **重跑部署精靈**：先把 repo 更新到新版（`git pull`），再執行 `scripts/deploy-kushi.sh`，每一步按 Enter 沿用上次的回答。最後一步問「已經註冊過擁有者的 passkey 了嗎？」，答是就不會寫入新的註冊碼。
- **fork 裡的 GitHub Action**（`.github/workflows/self-host-upgrade.yml`）：把 `kushi.deploy.json` commit 進 fork，在 fork 的 Settings → Secrets and variables → Actions 設定 `CLOUDFLARE_API_TOKEN` 與 `CLOUDFLARE_ACCOUNT_ID`（token 要有 Workers 的 Edit 權限，範圍只限你的帳號），並在 fork 的 Actions 頁面啟用 workflow。之後在 GitHub 上按「Sync fork」，fork 的 `main` 一更新就會自動部署；也可以在 Actions 頁面手動執行「Upgrade my Kushi」。新版如果多了 KV 或 R2 的 binding，Action 會失敗並列出缺的 binding，這時在本機重跑一次部署精靈建立資源，再 commit 更新後的 `kushi.deploy.json`。這個 workflow 在 kushi repo 本身不會執行；反過來，`check.yml` 的 `deploy` 與 `preview` job 也只在 kushi repo 執行，不會在 fork 裡把 repo 原本的設定部署到你的帳號。

伺服器在 `/.well-known` 回報 API 版本，app 支援目前版和前一版；伺服器太舊時，它會明確提示「請更新你的 Kushi 伺服器」。

## kushi repo 自己的部署

- **正式版**：`kushi.yurenju.me`。`main` 上的 check 通過後，`check.yml` 的 `deploy` job 執行 `wrangler deploy`。
- **網域**：正式版的 `kushi.yurenju.me` 和只給預覽用的 `kushi-preview.yurenju.me` 都是 Custom Domain，寫在 `wrangler.jsonc` 的 `routes`。`wrangler deploy` 每次都送出整份網域清單，沒寫在 `routes` 的 Custom Domain 會從 Worker 上拿掉，所以在 dashboard 加網域之後也要寫進 `routes`。`workers_dev` 與 `preview_urls` 都關掉：passkey 綁定網域，正式版與每個預覽各只有一個網址。自架的部署精靈會丟掉這些 `routes`，換成自架者自己的網域。
- **PR 預覽版**：PR 上的 check 通過後，`preview` job 等擁有者在 GitHub 上核准，再部署一份預覽，並在 PR 上留一則留言，之後每次部署都更新這則留言。從 fork 發的 PR 拿不到 secrets，會跳過這個 job。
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

- 路徑：授權頁 `/authorize`、token endpoint `/oauth/token`、動態用戶端註冊 `/oauth/register`、metadata 在 `/.well-known/oauth-authorization-server` 與 `/.well-known/oauth-protected-resource`。Kushi app 的 client ID metadata document 由伺服器自己提供：`/oauth/clients/app.json`。這些路徑都列在 `run_worker_first`。
- token 綁定的 resource 是請求的 origin，所以同一個 Worker 在正式網址和每個 PR 的預覽網址各自發自己的 token。
- client ID metadata document 要 `global_fetch_strictly_public` 這個 compatibility flag：元件用它從公開網路抓描述檔。
- OAuth 的狀態放在 KV（binding `OAUTH_KV`），附件放在 R2（binding `ATTACHMENTS`，以內容的 SHA-256 為 key，內容相同只存一份）。`wrangler.jsonc` 裡寫的是 kushi repo 自己的資源：KV namespace `kushi-oauth-kv` 的 id 和 R2 bucket `kushi-attachments`，由 CI 設定精靈（`scripts/setup-cloudflare.sh storage`，見下面「CI 的第一次設定」）建立並寫入；擁有者在合進 `main` 之前執行它。wrangler 4.172 起，binding 沒寫 id 時 `wrangler deploy` 預設會自己建立資源（auto provisioning），我們不依賴這個行為：資源由精靈建立，名稱固定、正式版與預覽分開。自架時部署精靈建立你自己的，把 id 寫進 `wrangler.self-host.json`，蓋掉 repo 的。CI 的 API token 除了 Workers，還要有 Workers KV Storage 和 Workers R2 Storage 的 Edit 權限。
- `wrangler preview` 不會自動建立資源，PR 預覽要的 KV（`kushi-preview-oauth-kv`）和 R2（`kushi-preview-attachments`）由同一個精靈建立，寫進 `wrangler.jsonc` 的 `previews` 區塊。在那之前，預覽上的 OAuth 和 API 用不了。

### 縮圖與 Cloudflare Images

圖片的縮圖（Thumbnail）由 Worker 用 Cloudflare Images 的 binding（`IMAGES`）產生。第一次有人要某張圖的縮圖時才做，做好存進 `ATTACHMENTS` 這個 R2 bucket 的 `thumbnails/` 底下，key 由縮圖規格和原圖的 SHA-256 組成，之後直接讀，不再轉換。

- binding 寫在 `wrangler.jsonc` 的頂層與 `previews` 區塊。它不需要建立資源，所以部署精靈沒有多一步，自架的人升級時自動帶上（重跑精靈或用 GitHub Action 都一樣），也不必改 `kushi.deploy.json`。
- CI 的 API token 不用多加權限：部署帶有 binding 的 Worker 只要那個 Worker 的 Editor（[Workers 的權限](https://developers.cloudflare.com/workers/authorization/workers/#bindings)）。Images 的權限是給直接呼叫 Images API 用的。
- **免費額度**：每個月不重複的轉換 5,000 次內免費，一張圖算一次（[Images 價格](https://developers.cloudflare.com/images/pricing/)）。
- **超過時**：沒有買 Images Paid 時，新的轉換失敗（錯誤 9422），不會收費。伺服器對還沒做過的縮圖回 503，清單照常，只是沒有新的縮圖；做過的仍然讀得到，下個月額度恢復後再補上。買了 Images Paid 則是每 1,000 次 0.5 美元。
- 超過 20 MB、SVG、AVIF（要 Cloudflare 的企業方案）、壞掉的圖片沒有縮圖。
- `wrangler dev` 用本機的模擬，不連 Cloudflare Images，也不算額度。

### Workers Logs 裡有什麼

伺服器的 log 都在 Cloudflare 的 Workers Logs（Worker 的 Observability 分頁），最多留 7 天，之後自己消失；伺服器不另外存一份。自架的伺服器寫在你自己的帳號裡，別人看不到。裡面有：

- **診斷紀錄**（Diagnostic Log，[ADR 0019](adr/0019-kushi-keeps-its-own-diagnostic-log-on-the-owner-s-server.md)）：一筆一行 JSON，欄位是 `_tag` 和 `packages/core/src/sync/diagnostics/kinds/` 裡那個種類列出的。伺服器每回應一個請求記一筆 `ServerRequest`：操作種類（`route`）、method、路徑代號、狀態碼、耗時、請求大小、操作 ID 和請求 ID。登入和授權的路由只記種類、狀態碼和耗時，MCP 另外記工具名稱和結果。app 的事件（沒接住的例外、它發出的 API 請求、本機副本的同步，以及啟動、打開筆記、存檔、改名、搬移、刪除、匯入和離線佇列的結果與耗時）由裝置分批送來，格式相同，另外有裝置代號、裝置送出的時間（`sentAt`）和伺服器收到的時間（`receivedAt`）；送事件的請求本身不記。使用者在「標記問題…」寫的那句話也在裡面（`ProblemMarker` 的 `words`），照原文，不換代號。
- **沒接住的例外**：訊息和 stack。
- **幾種警告**：OAuth 拒絕請求的狀態碼和錯誤代碼、Cloudflare Images 暫時做不出縮圖、讀不到某個 MCP client 公開的描述檔（含那份描述檔的網址）。

Kushi 寫進去的 log 沒有筆記內容、檔名、目錄名、筆記庫名稱、搜尋字詞、token 和請求的網址，除非使用者自己寫在標記的那句話裡。檔名換成 `f-7k3m9qx2ab` 這樣的代號，要有那個筆記庫的密鑰才對得回去。Workers 本來會自動記下每個請求的網址（invocation log），`wrangler.jsonc` 的 `observability.logs.invocation_logs` 把它關掉。關掉之後，Cloudflare 還是會在請求印出的每一列 log 旁附上網址（`$workers.event.request.url`、`$metadata.trigger`），所以 `observability.redact_query_string` 要開著，把查詢參數切掉：筆記路徑、搜尋字詞和登入用的代碼都只在那裡，剩下的路徑只有路由名稱和筆記庫 ID。這兩個設定在正式版、PR 預覽和自架都一樣，不要改。

升級之前已經留下的舊紀錄 7 天後自己過期。

agent 用 `pnpm diagnostics` 查這些事件，需要一把只有 `Workers Observability Read` 權限的 token，見 [agents/diagnostics.md](agents/diagnostics.md)。它用和 app 一起部署的 source map（`.map`，不進 service worker 的預先快取）把 stack 換回原始碼的位置。

每筆事件說明來自哪個環境和哪個版本：環境是 `wrangler.jsonc` 的 `KUSHI_ENVIRONMENT`（正式版與自架是 `production`，PR 預覽是 `preview`），commit 由部署的指令用 `--var KUSHI_COMMIT:<sha>` 帶上。自己手動部署時沒帶也可以，只是事件裡沒有 commit。用 `wrangler dev` 在本機跑時加上 `--var KUSHI_ENVIRONMENT:development`。

### PR 預覽：Worker Previews

PR 預覽用 Cloudflare 的 Worker Previews（`wrangler preview --name pr-<編號>`），網址是 `pr-<編號>.kushi-preview.yurenju.me`：`kushi-preview.yurenju.me` 這個 Custom Domain 關掉正式版（`enabled: false`）、打開預覽（`previews_enabled: true`），本身不回應，每個 Preview 掛在它底下的子網域。CI 用 PR 編號組出這個網址留言在 PR 上。以前用的 `wrangler versions upload --preview-alias`（Version URLs）不再適用，原因有二：Version URLs 和正式版共用同一組 binding，還在審的 PR 會碰到真正的筆記庫；有 Durable Object 的 Worker 也根本產生不了 Version URL。

- Preview 不繼承正式版的任何 binding，要用的都寫在 `wrangler.jsonc` 的 `previews` 區塊。
- 每個 Preview 的 Durable Object 由 Cloudflare 自動隔離，Preview 刪掉時資料一起刪掉；但 binding 本身（`VAULT`）仍要在 `previews` 區塊再寫一次，否則預覽裡的程式拿不到它。
- KV 和 R2 在 `previews` 區塊綁一組預覽專用的資源（`scripts/setup-cloudflare.sh storage` 建立）。這組資源和正式版分開，但所有 PR 的預覽共用同一組。
- Preview 數量有上限（Workers Paid 每個 Worker 500 個），超過時 Cloudflare 自動刪掉最舊的；PR 關閉時不另外清。
- 預覽用的註冊碼由 CI 的 secret 設定（`scripts/setup-cloudflare.sh storage` 產生兩個隨機碼、寫成 secret，並請你存進密碼管理器）：GitHub secrets `PREVIEW_SETUP_CODE`、`PREVIEW_RECOVERY_CODE` 經 `wrangler preview --secrets-file` 成為 Preview 的 `SETUP_CODE`、`RECOVERY_CODE`。agent 可以在預覽網址上打開 `/setup#<碼>`，用 Playwright 的軟體 authenticator（`context.credentials`）註冊 passkey、登入、操作。同一個 PR 的 Preview 共用 Durable Object，所以「建立擁有者」碼在一個 PR 上只能用一次，之後用「救回」碼（也只能用一次）。

預覽環境是 kushi repo 自己的 CI 設定，自架的人不需要。

## 新版本怎麼送到使用者手上

Kushi 是 PWA，service worker 會把整個 app 存在本機，所以部署之後，已經打開過的裝置不會馬上換版。換版的方式（見 issue #34）：

- **開啟或重新整理時**：載入時瀏覽器會檢查有沒有新版，有的話在背景下載，下載完自動重新載入一次。所以畫面會先是舊版，幾秒後自己跳成新版，重新整理一次就夠了。
- **使用中**：app 切回前景時、開著時每小時會檢查一次。找到新版時，畫面底部出現「有新版本」和「更新」按鈕，按了才換，不會在打字時突然重整。
- build 時會輸出 `version.json`，內容是完整的 commit。app 用不經過快取的請求讀它，所以就算 service worker 卡住，也知道自己是不是舊版。

### 手機上怎麼確認與強制更新

1. 點筆記庫名稱，選「版本」；還沒打開筆記庫時，點右下角的 commit hash。打開時會馬上檢查一次，顯示「目前版本」和「最新版」：「已是最新」代表不用做什麼；「下載中…」代表新版還在下載，稍等一下就會出現更新提示。
2. 如果一直卡在舊版，按「強制重設」再按「清除並重新載入」。這會解除 service worker、清掉 Kushi 的快取再重新載入；localStorage 和 IndexedDB 裡的資料（例如深淺色設定）不受影響。
3. 連強制重設都失敗時，才到瀏覽器設定裡刪除這個網站的資料（iOS：設定 → App → Safari → 進階 → 網站資料；Android Chrome：網址列左邊的圖示 → 網站設定 → 刪除資料）。這會連本機資料一起刪掉。

## GitHub environments

部署用的 `CLOUDFLARE_API_TOKEN` 能改正式版：Cloudflare 的權限最細只到一個 Worker，而正式版和 PR 預覽是同一個 Worker `kushi`。所以它不存成整個 repo 的 secret（有寫入權限的人改自己分支上的 workflow 就讀得到），而是放在兩個 environment 裡，由擁有者在 Settings → Environments 設定：

| Environment  | 保護                                       | Secrets                                                    |
| ------------ | ------------------------------------------ | ---------------------------------------------------------- |
| `production` | Deployment branches and tags 只允許 `main` | `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`            |
| `preview`    | Required reviewers 是擁有者                | 同上兩個，加 `PREVIEW_SETUP_CODE`、`PREVIEW_RECOVERY_CODE` |

- 每次部署預覽都要在 PR 的檢查頁面按 Review deployments 核准。核准等於把 token 交給那個 PR 的程式碼，所以先看過 PR 有沒有改 workflow、`scripts/`、build 設定或依賴的套件。
- Settings → Secrets and variables → Actions 的 repository secrets 裡不要留這四個 secrets。
- environment 要在 job 第一次執行之前建好：GitHub 遇到不存在的 environment 會自己建一個，但沒有任何保護。

## CI 的第一次設定、換帳號、輪替 token

這是 kushi repo 的 CI 部署用的設定，和上面自架伺服器的部署精靈是兩回事。執行設定精靈（wizard）。它會一步步帶你登入 Cloudflare、建立 API token、把 `CLOUDFLARE_API_TOKEN` 和 `CLOUDFLARE_ACCOUNT_ID` 存成 GitHub environment `production` 和 `preview` 的 secrets（要先建好，見上面「GitHub environments」），建立 KV 與 R2、產生預覽的註冊碼，最後觸發一次部署並打開網址確認。換帳號時，`yurenju.me` 這個 zone 要在新帳號裡，`wrangler deploy` 才能把 `routes` 裡的兩個網域掛上去：

```bash
scripts/setup-cloudflare.sh
```

CI 的 token 和帳號已經設定好、只缺伺服器要的儲存空間時，只跑新的部分：

```bash
scripts/setup-cloudflare.sh storage
```

它用你本機的 wrangler 登入建立（已經存在的就沿用，不刪任何東西）正式版的 KV `kushi-oauth-kv`、R2 `kushi-attachments`，和預覽專用的 KV `kushi-preview-oauth-kv`、R2 `kushi-preview-attachments`，把 id 寫進 `wrangler.jsonc`（頂層與 `previews` 區塊），請你 commit；接著帶你到 dashboard 幫 CI 的 token 加上 KV 與 R2 的權限；最後產生兩個預覽註冊碼，寫成 environment `preview` 的 secrets `PREVIEW_SETUP_CODE`、`PREVIEW_RECOVERY_CODE`，並顯示在畫面上讓你存進密碼管理器（不寫進任何檔案）。

需要先安裝並登入 `gh`（`gh auth login`），R2 要先在 Cloudflare dashboard 啟用。環境變數裡有 `GH_TOKEN`（或 `GITHUB_TOKEN`）時，`gh` 會用它而不是你登入的帳號；它沒有寫入 secrets 的權限時 `gh secret set` 會回 403，精靈會說明並給出 repo 的 environments 頁面（`https://github.com/<owner>/<repo>/settings/environments`），可以在那裡手動新增，或用 `env -u GH_TOKEN gh auth login` 之後重跑。

精靈只設定 PR 預覽的註冊碼。正式版的「建立擁有者」碼不經過 CI：PR 合進 `main`、CI 部署之後，產生一個隨機碼（例如 `node scripts/setup-cloudflare/cli.ts code`），用 `pnpm exec wrangler secret put SETUP_CODE` 寫入，再打開 `https://kushi.yurenju.me/setup#<碼>` 註冊第一把 passkey。passkey 全部遺失時，同樣產生新碼，用 `pnpm exec wrangler secret put RECOVERY_CODE` 寫入，打開 `/setup#<碼>`。精靈結束時會把這兩件事列在「還要手動做的事」裡。

API token 的權限：Developer Platform 底下的 Workers（舊版介面的 Workers Scripts: Edit 已標為 Legacy），Workers KV Storage: Edit、Workers R2 Storage: Edit（帳號層級），另加 Account Settings: Read，範圍只限 Kushi 用的帳號。Workers 這一項分兩個階段：

- **第一次部署用 Admin**：Cloudflare 規定建立新 Worker 要 Workers Admin，Editor 會在上傳資源時被擋（`No access to the specified resource`）。帳號裡還沒有 `kushi` 這個 Worker 時，PR 預覽也會失敗（`You cannot upload a new version of a Worker that does not yet exist`），要先等 `main` 部署過一次。
- **之後降回 Editor**：Worker 建好後，把 token 改成 Editor，範圍只限 `kushi` 這個 Worker。`wrangler deploy` 已用 Editor 實測過；`wrangler preview` 還沒，改用 Worker Previews 之後要重新確認 Editor 夠不夠。

wizard 會先問 Worker 存不存在：換 token 時直接給 Editor；新帳號先給 Admin，部署完再提醒你降回。

## 不做的事

- Cloudflare Access：登入只用 passkey，伺服器自己當 OAuth authorization server（[ADR 0012](adr/0012-passkey-only-login-with-the-server-as-its-own-oauth-server.md)）。
- 免費方案的額度保護。
