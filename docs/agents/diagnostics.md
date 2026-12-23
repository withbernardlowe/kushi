# 診斷紀錄

Kushi 為了查問題記下的事件叫**診斷紀錄**（Diagnostic Log，設計見 [ADR 0019](../adr/0019-kushi-keeps-its-own-diagnostic-log-on-the-owner-s-server.md)），寫在 Cloudflare 的 Workers Logs，留 7 天。`pnpm diagnostics` 把它查出來，照時間排好。它只讀不寫。

## 何時用

使用者回報正式版或 PR 預覽上的問題（同步失敗、很慢、畫面壞掉），而且發生在 7 天內：先查，再讀程式碼猜原因。

使用者貼了像 `K7M-3QX` 的編號時，那是他用 app 的「標記問題…」留下的**問題標記**，直接用它查，不用問時間和裝置。沒有編號時先問清楚大概是什麼時候、在哪台裝置。

這些情況查不到：

- 本機模式：事件不送到伺服器。請使用者執行「標記問題…」下載**診斷檔**，再用 `--file` 讀，見下面。
- 裝置還沒送出：離線時留在裝置上，連上之後才送。CLI 要等下一次 `kushi sync`。
- 剛發生的事：Workers Logs 通常要 15 到 60 秒才查得到，等一下再查。
- 伺服器沒接住的例外：它在 Workers Logs 裡，但不是診斷紀錄的事件，這個指令不列出來。看到 `status=500` 的 `ServerRequest` 時，請擁有者到 Cloudflare 的 Observability 分頁看同一個時間的錯誤。

## 怎麼查

```bash
pnpm diagnostics K7M-3QX                           # 問題標記的前 15 分鐘到後 5 分鐘
pnpm diagnostics                                   # 最近一小時
pnpm diagnostics --from 3h --to 1h                 # 三小時前到一小時前
pnpm diagnostics --from 2026-12-20T21:00+08:00     # 從那時到現在
pnpm diagnostics --from 1d --device 3f2a91c0       # 一台裝置，和伺服器替它做的事
pnpm diagnostics --from 1d --kind files            # 有要求 files 的操作
pnpm diagnostics --rows --from 10m                 # 原始的每一列 log，見下面「原始的 log」
pnpm diagnostics --file kushi-diagnostics-K7M-3QX.jsonl K7M-3QX   # 診斷檔裡，標記的前後
```

- 編號：列出標記的那台裝置，和伺服器在同一個筆記庫（或沒記是哪個筆記庫）的事件，不列別台裝置的。標記本身是 `ProblemMarker`，`words` 是使用者寫的話，沒寫就沒有。大小寫和中間的 `-` 都不拘，不能和 `--from`、`--to`、`--device`、`--kind` 一起用。找不到時，可能是裝置還沒送出，或已經超過 7 天。
- `--from`、`--to`：多久以前（`30m`、`2h`、`3d`），或帶時區的時間。使用者說的時間通常是他當地的時間，換算時區由你來，指令不猜。
- `--device`：裝置代號，或它的開頭。伺服器的事件不帶裝置，所以只列出和那台裝置同一次操作的。
- `--kind`：事件種類（`ServerRequest`），或請求要做的事（`route`，例如 `files`、`search`）。種類列在 `packages/core/src/sync/diagnostics/kinds/`。
- `--file`：讀一個診斷檔（本機模式的「標記問題…」下載的，一行一筆 JSON），不查伺服器，不需要 token。編號寫在檔名裡，加上它就只看標記的前後；其他選項也能一起用，沒給時間就列出整個檔案。檔案是那個瀏覽器當時留著的本機模式事件，最多 7 天，所有本機筆記庫的都在裡面，不分是哪一個。檔案裡沒有檔名和內容，但有使用者寫的那句話，不要 commit。
- 一次操作裡只要有一筆在時間範圍內、有一筆是那台裝置、有一筆是那個種類，就整個列出來。
- 什麼都沒找到時，它會說這段時間裡有哪些種類和裝置。
- `--json`：一行一筆，給出 log 裡原本的事件，欄位最完整，ID 也不縮短。要統計或篩選就用它接 `jq`。

- `--rows`：印出原始的每一列，只能和 `--from`、`--to` 一起用，見下面。

結束代碼：`0` 查完了（沒找到也是），`1` 查不了，`2` 參數不對。「結果不完整」這類提醒印在 stderr。

### 原始的 log

`--json` 只給出事件本身。`--rows` 給出 Workers Logs 的每一列，一行一筆 JSON，包括 Cloudflare 自己加的欄位（`$metadata`、`$workers`）和不是診斷紀錄的 log。時間是寫進 log 的時間，不是事件發生的時間。token 和其他輸出一樣不會印出來。

**事件裡沒有網址，但原始的一列有**：Cloudflare 會附上請求的網址，查詢參數已經切掉（`observability.redact_query_string`，在 PR 預覽上確認過），只剩路由和筆記庫 ID。這個設定部署之前的紀錄仍有完整的網址，裡面可能有筆記路徑和搜尋字詞，7 天後才過期；沒接住的例外，訊息裡也可能有別的內容。所以平常不要用 `--rows`，也不要把它的輸出貼進對話、issue 或 PR。只想知道有沒有網址時，列出含網址或 API 路徑的欄位名稱就好，不印值：

```bash
pnpm --silent diagnostics --rows --from 10m |
  jq -r 'paths(strings | test("https?://|/api/|^[A-Z]+ /")) | map(tostring) | join(".")' | sort | uniq -c
```

## 怎麼讀

```text
── operation 9b1c…, 2 events
  2026-12-20T11:59:58.000Z  server  ServerRequest  12 ms  route=list status=200 steps=authorize:2,answer:10
  2026-12-20T11:59:59.000Z  app 3f2a91c0  …  1500 ms  …
```

- 時間是 UTC。它是事情**結束**的時間，減掉耗時才是開始。
- 裝置的時鐘不準時，印出的時間已經換成伺服器的時鐘；`--json` 的 `at` 是裝置原本的時間，`sentAt`、`receivedAt` 是送出時裝置的時間和伺服器收到的時間。
- 同一個操作 ID 或請求 ID 的事件放在一起。裝置記的耗時減掉伺服器記的耗時，大約就是花在網路上的時間。
- 伺服器的時鐘只在 I/O 之後前進，所以它的耗時主要是等 I/O 的時間，純運算會偏低。
- `f-…`、`d-…` 是檔案和目錄的代號，同一個檔案在每台裝置和伺服器上都相同。事件裡沒有檔名；需要知道是哪個檔案時問使用者，見下面。
- 不是正式版的事件會多一欄 `environment`。

### app 的操作

欄位的意思寫在 `packages/core/src/sync/diagnostics/kinds/` 各個檔案裡。

- 啟動慢看 `AppStarted`，打開筆記慢看 `NoteOpened`，存檔失敗看 `NoteSaved`，改名和搬移看 `EntryMoved`，刪除看 `EntryDeleted`，匯入看 `FilesImported`。
- `outcome` 是結果，`error` 是錯誤的 `_tag`，`cause` 是包在裡面的原因，例如 `VaultAccessFailed` 底下的 `ServerFailed`。
- `AppStarted` 的 `list` 和 `note` 同時進行，都從筆記庫打開時起算，不能相加。
- 遠端模式離線時，`NoteSaved` 的 `saved` 只表示存進待送清單。送出的結果看 `PendingSent`，斷線和恢復看 `ConnectionChanged`。
- 衝突副本是 `ConflictCopyMade`，和產生它的 `NoteSaved` 或 `PendingSent` 有相同的操作 ID。
- `status` 是伺服器失敗時的 HTTP 狀態碼（`ServerFailed`），用來分辨 500 和 503。
- `NoteOpened` 的 `render` 包含建立編輯器和瀏覽器第一次排版、繪製。繪製完成之前就能打字，所以會比 `AppStarted` 的 `note` 多一點。分頁在背景時不會繪製，只算到能打字為止。
- `PendingSent` 的 `refused` 是伺服器沒有接受、也不會再送的變更，例如離線時刪除的檔案已經被別的裝置改過。它不算在 `sent` 裡。
- 直接讀寫伺服器時（沒有本機副本），打開筆記、存檔、改名、搬移、刪除、匯入和 `PendingSent` 發出的請求（`ClientRequest`、`ServerRequest`）和操作有相同的操作 ID。例外要用時間和裝置對照：打開筆記前先存檔的請求屬於那次 `NoteSaved`，操作前後重新列出檔案、刪除前檢查連結、讀取拖進來的檔案時的請求，各有自己的操作 ID。
- 有本機副本時，這些操作讀寫的是電腦上的目錄，送到伺服器的請求屬於後面的 `Sync`。第一次同步完成前直接向伺服器讀寫的請求，各有自己的操作 ID。

### 同步

本機副本和 `kushi sync` 的同步，種類和欄位的意思寫在 `packages/core/src/sync/diagnostics/kinds/sync.ts`：

- `Sync`：一次同步結束。`scope` 是完整同步（`full`）、只送 Kushi 改的檔案（`files`）或只收伺服器推來的（`received`）；`triggers` 是觸發原因，可能不只一個；`steps` 是每一步的耗時，其中 `lock` 是等別的同步或別的分頁。`pausedMs` 是電腦睡著或分頁被瀏覽器暫停的時間，算在 `durationMs` 裡。
- `SyncStarted`：同步開始。有它、卻沒有同一個操作 ID 的 `Sync`，表示那次同步沒有結束（關掉分頁，或還在跑）。它在完整同步發現有事要做，或任何同步超過 1 秒時才記，`agoMs` 是那時已經開始多久。
- `SyncStalled`：超過 30 秒沒有進展，`step` 是停在哪一步；`SyncResumed` 是之後又動了。睡眠和暫停的時間不算。
- `outcome=needsFullSync`：單檔同步沒把握，後面接著一次完整同步，兩筆都有 `fullSyncReason`。
- `IdleSyncs`：沒有任何變更的連續同步併成一筆，每種 `scope` 各自併，最多併 10 分鐘。這些同步沒有自己的 `Sync`。
- `SyncFile`：個別檔案失敗、超過 5 秒，或剛開始被留著不同步（`action=leave`）。其他檔案只在 `Sync` 的總數裡。同步中讀寫檔案的 `ClientRequest` 也只在失敗或超過 5 秒時才有，伺服器的 `ServerRequest` 則每個請求都有。
- `FolderLook`：定期檢查目錄，只在發現變更或超過 1 秒時才記。
- `source=cli` 是 `kushi sync`：只有完整同步，也不等鎖，所以沒有 `files`、`received` 和 `lock`。它的裝置代號是那台電腦的 CLI 自己的，和同一台電腦上的瀏覽器不同。指令被強制結束（例如 `SIGTERM`）時，還沒寫進磁碟的最後一秒，以及還在合併的 `IdleSyncs` 會不見。

### 代號是哪個檔案

代號只有使用者的 Kushi 換得回來。先想需不需要知道：同一個代號反覆出錯、副檔名和大小，通常不用檔名就看得出來。需要時把完整的代號給使用者，請他這樣找：

> 請在 Kushi 打開出問題的那個筆記庫，按 ⌘O（Windows、Linux 是 Ctrl+O，手機是「搜尋」），貼上 `f-…`。會列出那個檔案：是筆記就能打開，其他檔案只顯示路徑。

- 檔名是使用者的私人內容。告訴他不必把檔名貼給你；先請他說明那個檔案有什麼特別的，例如很大、剛改過名、別的程式也在寫它。他給了檔名，也不要寫進 issue、commit 或 PR。
- 要在同一個筆記庫裡找，別的筆記庫的密鑰不同。遠端筆記庫在任何一台登入的裝置上都可以，離線也行，只要那台裝置連線打開過它。
- 本機模式的代號來自那個瀏覽器自己的密鑰，只能在產生診斷檔的同一個瀏覽器裡找。清除網站資料後密鑰會換掉，舊的代號就找不到了。
- 找不到（只出現「建立〈f-…〉」）：檔案已經刪除、改名或搬走，或是裝置剛第一次打開這個筆記庫，還沒拿到密鑰，等幾秒再貼一次。改名和搬移的事件同時帶新舊兩個代號，可以用新的那個再找。
- 目錄的代號 `d-…` 不能這樣找。

### stack

app 的 stack 用部署中的 source map 換回原始碼的位置，後面的括號是壓縮後的位置。只有部署中的那一版有 source map。事件來自別的版本時，指令印出它的 commit，以及怎麼 build 那一版、再用 `--app http://localhost:4173` 查一次。

預設讀 `wrangler.jsonc` 裡正式版的網域。PR 預覽和自架的伺服器用 `--app` 指定，例如 `--app https://pr-12.kushi-preview.yurenju.me`。PR 預覽是從 GitHub 的 merge commit build 的，自己 build 的檔名可能對不上，所以先試預覽的網址。

## 設定

只從環境變數讀，不讀 `.env`：

| 變數                    | 內容                                                                                 |
| ----------------------- | ------------------------------------------------------------------------------------ |
| `KUSHI_LOGS_TOKEN`      | Cloudflare API token，**只給 `Workers Observability Read`**，範圍限 Kushi 所在的帳號 |
| `CLOUDFLARE_ACCOUNT_ID` | 帳號 ID，32 個十六進位字元，不是秘密                                                 |

不用 `CLOUDFLARE_API_TOKEN`：wrangler 會自動讀它，CI 的那一把還有部署權限。

token 由擁有者建立：Cloudflare dashboard 的 My Profile → API Tokens → Create Token → Create Custom Token，Permissions 選 Account、Workers Observability、Read，Account Resources 只選那個帳號。Account ID 在 Workers & Pages 的頁面上。

agent 缺 token 時，請擁有者照下面設定。**不要請他把 token 貼進對話**，也不要把它寫進檔案、指令的參數或 commit。

### 一般電腦

在 shell 的設定檔，或密碼管理工具的 shell 整合裡 export 這兩個變數，再重開 agent。

### Docker Sandbox

用 `sbx secret set-custom`，在**主機**上執行。sandbox 裡只看得到佔位值，主機上的 proxy 在請求送往 `api.cloudflare.com` 時才把 `Authorization` 裡的佔位值換成真的 token：

```bash
read -rs TOKEN && printf '%s' "$TOKEN" | sbx secret set-custom \
  --host api.cloudflare.com --env KUSHI_LOGS_TOKEN --value-stdin; unset TOKEN
```

- `CLOUDFLARE_ACCOUNT_ID` 不是秘密，在 sandbox 裡 export，或寫在指令前面：`CLOUDFLARE_ACCOUNT_ID=… pnpm diagnostics`。
- sandbox 的網路規則要允許 `api.cloudflare.com`，要讀 stack 時還有 app 的網域。
- 這是 sbx 的[實驗性功能](https://docs.docker.com/reference/cli/sbx/secret/set-custom/)，用法可能會變。在真的 sandbox 裡確認過：設定之後，已經在跑的 sandbox 不用重開就讀得到 `KUSHI_LOGS_TOKEN`，它是佔位值，查詢會成功。

### 雲端 session

在 claude.ai/code 的環境設定裡：

1. **Network secrets** 加一個 Bearer secret，host 是 `api.cloudflare.com`。token 留在 session 外面，由 Anthropic 的 proxy 加進請求，加了之後那個 host 也連得到。
2. **Environment variables** 設 `CLOUDFLARE_ACCOUNT_ID`，以及 `KUSHI_LOGS_TOKEN=network-secret`。後者只是佔位值，因為指令需要它有值。

proxy 會不會蓋掉請求裡已經有的 `Authorization`，[文件](https://code.claude.com/docs/en/cloud-environments.md#add-network-secrets)沒有寫，還沒確認過。不行的話只能把真的 token 設成環境變數，那樣用得到這個環境的人和 agent 都讀得到它。

### CI

現在沒有 workflow 用到它。需要時把 token 存成 GitHub secret `KUSHI_LOGS_TOKEN`，只在用到的那一步放進 `env`，和部署用的 `CLOUDFLARE_API_TOKEN` 分開。public repo 的 log 是公開的，不要在那裡印出查到的事件。

## 加新事件

1. 在 `packages/core/src/sync/diagnostics/kinds/` 加一個檔案，用 `field.*` 列出欄位，再加進 `kinds/index.ts` 的 `KINDS`。型別、解析和路徑代號都從欄位推導，`pnpm diagnostics` 不用改。
2. 欄位只放數字、布林、固定的字串、錯誤的 `_tag`、ID、stack 和路徑。筆記內容、檔名、搜尋字詞、token、網址、例外的 message 都不記。唯一的例外是問題標記的 `words`（`field.words`），那是使用者知道會送出才寫的話，別的事件不要用它。需要別種欄位時先看 ADR 0019。
3. 一個操作在**結束時記一筆**，帶 `durationMs` 和 `steps`，不要在中間寫很多行。會跑很久的另外在開始時記一筆，這樣卡住的也看得出來。
4. 用傳進來的 `Recorder` 記，沒有傳入時用 `noRecorder`。記錄不能影響功能：不等它，也不處理它的失敗。
5. 屬於同一次操作的事件和請求帶同一個操作 ID（`Operation.id`），查的時候才會放在一起。
6. 測試用 `createMemoryRecorder`，伺服器用 `captureLog()`，見 [testing.md](testing.md)。
