# 診斷紀錄自己記，送到使用者自己的伺服器，不接 Sentry

擁有者遇到問題時（同步失敗、畫面壞掉，或沒有錯誤但特別慢），agent 沒有資料可查，只能讀程式碼猜原因。所以 Kushi 自己記**診斷紀錄**（Diagnostic Log，見 [GLOSSARY](../../GLOSSARY.md)）：每個重要操作結束時記一筆帶 `_tag` 的事件，寫下做了什麼、每一步花多久、結果如何。app 和 CLI 的事件送到使用者自己的 Kushi 伺服器，和伺服器自己的請求紀錄一起寫進 Cloudflare 的 Workers Logs，留 7 天。

理由：

- 預期錯誤都在 `Result` 裡（[ADR 0003](0003-own-result-library-instead-of-effect.md)），不會變成例外，Sentry 這類服務自動抓不到。
- 「慢」和「卡住」沒有錯誤，本來就要自己埋點。
- 資料不離開使用者自己的帳號，其他自架者的資料也不會傳給 Kushi 的作者。

規則：

- **欄位只能是安全的東西。** 事件的欄位只能是數字、布林、固定的字串、錯誤的 `_tag`、ID、程式碼的位置或路徑（`packages/core/src/sync/diagnostics/field.ts`），沒有放一般文字的欄位。筆記內容、搜尋字詞、token、網址和例外的 message 都不記；把它們當欄位記下時型別檢查會失敗，繞過型別的在記錄時也會被丟掉。
- **路徑換成代號。** 每個筆記庫有一把隨機密鑰，存在它的 Durable Object，經由 migration 產生，不會改變。代號是用密鑰對路徑做 HMAC-SHA-256 再截短，檔案是 `f-` 加十個字、目錄是 `d-` 加十個字；同一個檔案在每台裝置和伺服器上的代號都相同。另外記大小和常見的副檔名，不常見的記成 `other`，因為最後一個點後面可能是檔名的一部分。事件離開裝置的那一刻才換代號（`sentEvent`），所以離線、還沒拿到密鑰時也能先記。
- **密鑰只給能讀那個筆記庫的裝置**：`GET /api/vaults/:id/path-key`。整合金鑰不能拿，密鑰也不寫進 log。它不是筆記庫的內容，所以不放進 `ServerVault`。
- **記錄不能影響功能。** 記錄介面（`Recorder`）由外面傳入，不回傳錯誤也不丟例外；沒有傳入時什麼都不記。
- **事件只送到它所屬筆記庫的那台伺服器。** 裝置上每筆事件都記著要送到哪台伺服器，本機模式的事件沒有這個值，之後登入伺服器也不會送出。送的規則（分批、保留多久、重試）在 `packages/core/src/sync/diagnostics/outbox.ts`，app 和 CLI 共用；送事件的請求本身不記。
- **例外只記已知的名稱和程式碼位置。** 例外的 `name` 可以是任何文字，所以不在清單上的記成 `other`。
- **伺服器關掉自動的 invocation log**，因為它記下請求的網址，裡面有筆記路徑和搜尋字詞。改由 Worker 每個請求自己記一筆 `ServerRequest`。
- 事件的種類不認得、或有不認得的欄位時略過，其他照收，讓新舊版本的 app 和伺服器可以一起用。

## Considered Options

- **Sentry、PostHog**：自動抓得到例外，也有 session replay。但資料要交給第三方，而我們要的大多不是例外。
- **自架 GlitchTip 或 Bugsink**：資料留在自己手上，但要多架一台伺服器，對每個自架者都是負擔，一樣要自己埋點。
- **留著 invocation log，把路徑移出網址**：要改每一個 API 路由，而且舊的 client 還是會送出帶路徑的網址。

## Consequences

- 沒有 session replay，紀錄只留 7 天，並且依賴 Cloudflare 的查詢 API。
- Workers Logs 每個請求總共最多留 256 KB 的 log（不是每一行），超過的會丟掉，所以裝置一批送出的事件要遠低於它。
- 缺陷（`panic`）的 message 會隨著沒接住的例外進 Workers Logs，所以伺服器會執行到的程式不能把路徑或內容寫進 message。
- 筆記庫的 schema 多一步，升級之後不能退回沒有這一步的伺服器版本（和以前每一步 migration 一樣）。
- 需要 replay，或開始收其他使用者的資料時，重新考慮這個決定。
