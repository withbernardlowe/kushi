# 大附件由 Worker 直接寫進 R2，hash 由 R2 在寫入時驗證

[ADR 0011](0011-self-hosted-kushi-server-caches-on-demand-and-does-whole-vault-work.md) 讓每個筆記庫用一個 Durable Object，附件（Attachment）放在 R2、以內容的 SHA-256 當 key，由所有筆記庫依內容共用。原本上傳時 Worker 把整個檔案經由 RPC 交給 Durable Object，由它算 hash、寫進 R2；讀取時也由它從 R2 讀出整個檔案、經由 RPC 交回 Worker。Durable Object 的 RPC 一次最多 32 MiB，所以超過的附件上傳和讀取都會失敗（#215）。

現在附件不再經過 Durable Object。上傳帶 `Kushi-Hash`（內容的 SHA-256）時，Worker 把 request body 直接串流寫進 R2，key 是那個 hash，並用 R2 `put` 的 `sha256` 選項讓 R2 在寫入時驗證，內容對不上就回 `hash_mismatch`。R2 已經有這個 hash 時不重寫，但 Worker 仍把 body 串流過 `crypto.DigestStream` 算一次 hash 比對，因為 R2 是共用的：只知道一個 hash，不能就把別人的內容放到自己的路徑上讀出來。R2 拒絕寫入時，它的錯誤訊息不是穩定的介面，所以 Worker 不看訊息：body 在送進 R2 的途中也流過 `crypto.DigestStream`，整個 body 都流過、算出的 hash 和宣稱的不同，才回 `hash_mismatch`，其他情況都是 R2 本身的失敗。R2 只收長度已知的串流，所以這條路需要 `Content-Length`（經由 `FixedLengthStream` 交給 R2，長度不符時寫入失敗）；帶 `Kushi-Hash` 卻沒有 `Content-Length` 的附件上傳是格式不對的請求（400 `invalid_request`），不改成整包讀進記憶體。Kushi app 上傳的是一段 bytes，一定帶 `Content-Length`。寫進 R2 之後，Worker 只把 hash 與路徑交給 Durable Object 記下（目錄、歷史、版本照舊）。讀取時 Durable Object 只回答路徑對應的 hash 與版本，Worker 從 R2 串流回傳內容。

不帶 `Kushi-Hash` 的上傳（整合金鑰、舊版客戶端）最多 32 MB：Worker 讀完整個 body、自己算 hash，再走同樣的寫入流程。沒有 `Content-Length` 時邊讀邊累計大小，一超過上限就停止讀取、回 `too_large`，不先把整個 body 讀完。筆記（UTF-8 的 `.md`，最多 1.5 MB）也讀完整個 body，因為要先看它是不是 UTF-8 才知道存進 Durable Object 的 SQLite 還是 R2；筆記的文字照舊存在 SQLite。任務檔案（`.kushi/tasks.json`）是例外的非筆記：每勾一次任務就改寫一次，放進 R2 會永久多一份，所以它是 UTF-8、又不超過筆記的上限時，文字也存在 SQLite，其他情況照附件的方式存進 R2（`packages/core/src/sync/kept-text.ts` 的 `isKeptAsText`）。它不進搜尋與連結索引，歷史版本一天最多一份、保留 30 天；一天是從那份版本開始算的 24 小時，不是日期，因為伺服器不知道使用者的時區，用 UTC 的日期會讓當地的一天出現兩份。Kushi app 每次上傳都帶 `Kushi-Hash`，用原生的 SHA-256（Web Crypto）計算。

## Considered Options

- **照舊經過 Durable Object 的 RPC**：32 MiB 是 RPC 的上限，改不了；就算把檔案切成幾次 RPC，整個檔案也會同時放在 Worker 和 Durable Object 的記憶體裡（各 128 MB）。
- **分段上傳（R2 multipart upload）**：可以超過 100 MB，但協定要多出開始、上傳一段、完成三種請求，客戶端要處理中斷後續傳。100 MB 已經是 Cloudflare Free 與 Pro 方案單一 request body 的上限，目前用不到更大的附件；上限是常數、錯誤帶上限，以後需要時再加，不必推翻這次的做法。
- **不驗證 hash**：Worker 直接相信客戶端宣稱的 hash。R2 由所有筆記庫依內容共用，這樣任何人都能在別人檔案的 hash 底下寫進錯的內容。另一種驗證法是 Worker 邊串流邊算 hash，先寫到暫時的 key、對了再搬過去，但 R2 不能改名，要多寫一次。所以由 R2 在寫入時驗證。

## Consequences

- Worker 不再把整個附件放在記憶體裡，也不碰 RPC 的上限；大附件只受 100 MB 的上限限制。
- 一個附件寫進 R2 之後，Durable Object 可能因為版本衝突而不記下它，R2 裡就多了一個沒有路徑指到的物件。R2 本來就不刪附件（不同筆記庫、歷史版本都可能指到它），所以這沒有改變什麼。
- 帶 `Kushi-Hash` 的 `.md` 檔案仍然整個讀進 Worker 的記憶體：不是 UTF-8 的 `.md` 算附件，最大可以到 100 MB。這種檔案很少見，先接受。
- 客戶端算 hash 的成本移到上傳之前，所以 app 用原生的 SHA-256，不用 `@kushi/core` 純 JS 的實作。
