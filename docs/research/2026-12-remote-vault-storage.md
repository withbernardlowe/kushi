# 研究：遠端模式的筆記庫放在哪裡、本機要存多少

調查日期：2026-12-14。目的：在設計 M2 遠端模式之前，先弄清楚兩件事。第一，遠端模式是否必須在本機鏡像（mirror）所有筆記，至少全部的 Markdown 文字。第二，能不能直接用通用的雲端硬碟（wspc drive、Dropbox、Google Drive 等）當遠端，還是得做 Kushi 自己的遠端儲存。觸發點是 [issue #20](https://github.com/yurenju/kushi/issues/20)：改名或搬移筆記時要改寫其他筆記的 `[[ ]]` 連結，而要找出誰連到被改名的筆記，就得讀過所有筆記的文字。

來源規則：只用一手來源，也就是官方文件、官方的機器可讀規格（OpenAPI、API discovery 文件、Dropbox 的 `.stone` 規格）、原始碼（連結固定在調查當天的 commit）、規格（RFC、WHATWG）、官方部落格與 changelog。論壇上身分無法確認的人的說法標「社群說法」，我自己的推論標「推測」。我自己對公開端點送出、不帶帳號的請求（CORS preflight、OAuth metadata）標「實測」。這次的網路環境擋掉了 webkit.org、developer.apple.com、developers.google.com、dropbox.com 的部分頁面，能讀 GitHub 原始檔的就讀原始檔；只讀到搜尋引擎摘錄的，標「〔摘錄〕」。來源編號見文末。

已經有的研究不重做：

- SilverBullet 的同步架構（伺服器存檔案、瀏覽器在 IndexedDB 存整個空間的副本、用 `SyncSnapshot` 比對），以及「遠端模式要一次拿到整份檔案清單，不要一層一層列」的推論，見 [2026-12-vault-file-discovery.md](2026-12-vault-file-discovery.md) 的〈SilverBullet〉與〈對 M2 遠端模式的影響〉。
- 後端放在 Cloudflare（Workers、Durable Objects、R2）的部署面，見 [2026-12-frontend-architecture-on-cloudflare.md](2026-12-frontend-architecture-on-cloudflare.md)。

## 結論摘要

- **遠端模式應該在本機鏡像全部的 Markdown 文字，圖片等其他檔案只存清單，用到才抓（推測，根據下面每一條）。**
  - 我調查的軟體，沒有一個對筆記本文做「只列不下載」：Remotely Save、Joplin、Logseq、Obsidian Sync 都在本機保留全部筆記文字 [RS2][J1][L1][O3]。
  - 有按需下載的只有附件這一層：Joplin 有官方設定 `sync.resourceDownloadMode` [J7]；Logseq DB 版的原始碼裡有渲染時才下載資產的路徑 [L4]。
  - Obsidian 官方明說它需要整個筆記庫都在本機，「updating links when renaming a file」就是它舉的例子；它也要求關掉雲端硬碟的 on-demand 下載 [O1]。這正是 #20 的處境。
- **wspc drive 合格，而且是調查的服務裡最合適的一個。**
  - `manifest` 一次列出整個 library 的檔案。每個檔案帶 `entry_version`（每次變更遞增的整數）與 `content_sha256`；用 `since_cursor` 可以只拿變更，`resync_required` 告訴你要重來 [K2]。
  - 寫入可以帶 `expected_entry_version` 做條件式寫入（`0` 表示必須不存在），衝突回 409 `VERSION_CONFLICT` [K2]。
  - 搬移在伺服器端進行，內容與歷史跟著走 [K2]。
  - OAuth 2.1 支援 PKCE、公開用戶端（不需要 client secret）、refresh token 與動態註冊 [K3]。API 與 token 端點都允許任何來源的 CORS（實測）[K4]。
  - 缺點：沒有目錄這種實體，搬移只能一個檔案一個檔案搬，沒有跨檔交易，也沒有一次讀很多檔案的 API [K2]。
- **Dropbox 合格。** 有遞迴列檔加上可續用的 cursor，有 longpoll，有 `update(rev)` 條件式寫入，有保留 `id` 與歷史的伺服器端搬移，並支援 PKCE 加 refresh token [D1][D3]。另外有 `download_zip`，可以一次下載整個資料夾 [D1]。
- **Google Drive 不合格。**
  - v3 API 沒有伺服器端的條件式寫入：`files.update` 沒有條件參數，File 也沒有 `etag` [G1]。
  - 沒有遞迴列出某資料夾的查詢 [G3]。
  - 要打開使用者既有的筆記庫，需要 restricted scope `drive`，每年要做付費的第三方安全評估（CASA）[G8]。`drive.file` 用 Picker 選資料夾之後能不能看到資料夾裡既有的檔案，官方文件沒有寫，未確認 [G11]。
  - 純前端拿不到 refresh token [G6]。
- **OneDrive 大致合格，但有疑點；WebDAV 要看伺服器；S3／R2 適合當 Kushi 自己的後端，不適合當「使用者的雲端硬碟」。**
  - OneDrive：SPA 的 refresh token 24 小時就過期 [M5]；simple PUT 的 `If-Match` 未確認。
  - WebDAV：CORS 與 sync-collection 都看伺服器支不支援。
  - S3／R2：沒有改名，也沒有給一般使用者的 OAuth [A1][A5]。
- **只用通用硬碟，#20 改名就沒有原子性（推測）。** 流程只能是先條件式搬移，再逐篇條件式改寫連結。中途斷線或衝突時，要靠本機記下「還沒改完的連結」之後補做。這在任何通用硬碟上都一樣，連 wspc drive 也是。
- **瀏覽器的本機快取可以放得下全文，但不能當唯一的副本（推測）。**
  - Safari 17 起與 Chrome 的配額都以磁碟總容量的百分比計，每個 origin 約 60% [B1][B2]。
  - 清除（eviction）是整個 origin 一起清 [B1][B8]。
  - iOS 上 `persist()` 實際能不能拿到 true 有疑點 [B11]。
  - 所以未同步的變更要盡快推上去，本機的鏡像要能從遠端重建。

## 比較表

「整份清單」指能不能用少數幾次請求拿到整個筆記庫的檔案與版本，而不是一層一層走。

| 服務              | 整份清單＋每檔版本                                                                            | 變更清單                                                     | 條件式寫入                                                        | 伺服器端搬移                                                         | 瀏覽器直連（CORS、OAuth）                                                        | 打開既有的筆記庫                                                                                     |
| ----------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| wspc drive        | 有：`manifest`，cursor 分頁；`entry_version`、`content_sha256` [K2]                           | 有：`since_cursor`、`latest_cursor`、`resync_required` [K2]  | 有：`expected_entry_version`，`0` = 必須不存在；409 [K2]          | 有，只能搬檔案，ID 與歷史保留；無目錄、無批次 [K2]                   | 可：CORS `*`（實測）[K4]；PKCE、公開用戶端、refresh token [K3]                   | 筆記庫要放在 wspc drive 的一個 library 裡；scope 只有 `wspc:full` [K3]                               |
| Dropbox           | 有：`list_folder` `recursive`，每頁上限 2000；`rev`、`content_hash`、`id` [D1]                | 有：cursor ＋ `list_folder/continue`；longpoll 免 token [D1] | 有：`update(rev)`，衝突回 `path/conflict` 或另存衝突副本 [D1]     | 有：`move_v2` 可搬資料夾，`id` 與歷史保留；批次不是原子的 [D1]       | 可：有 CORS 的官方作法 [D2]；PKCE ＋ offline refresh token，不需 secret [D3][D4] | Full Dropbox 權限可以；App folder 權限只能用 `/Apps/<app>/` [D1][D5]                                 |
| Google Drive      | 沒有遞迴查詢，要逐層走或列出全部再自己組樹；`version`、`md5Checksum`；v3 沒有 `etag` [G1][G3] | 有：`changes.list`，範圍是整個帳號；push 要伺服器 [G1][G4]   | **沒有**（v3 無條件參數）[G1]                                     | 有：改 `parents`／`name`，ID 不變，可搬資料夾；batch 非交易 [G1][G5] | 受限：純前端只有 token model，沒有 refresh token [G6]                            | **最大障礙**：`drive` 是 restricted，要年度 CASA；`drive.file` 能否看到既有檔案未確認 [G8][G10][G11] |
| OneDrive（Graph） | 有：`delta` 回整棵子樹；`eTag`、`cTag` [M1][M2]                                               | 有：`deltaLink` [M1]                                         | 部分：upload session 的 `If-Match` 回 412 [M3]；simple PUT 未確認 | 有：PATCH `parentReference`，ID 不變（本次未重讀文件）               | 可：SPA ＋ PKCE，但 refresh token 24 小時過期 [M4][M5]                           | 一般委派權限即可                                                                                     |
| WebDAV            | `PROPFIND` `Depth: infinity`，伺服器可以拒絕；`getetag` [V1]                                  | RFC 6578 sync-collection，看伺服器 [V2]                      | 有：`If-Match` → 412 [V3]                                         | 有：`MOVE` 可搬集合 [V1]                                             | 看伺服器的 CORS 設定，認證多半是帳密                                             | 使用者要自備伺服器                                                                                   |
| S3／Cloudflare R2 | 有：`ListObjectsV2` 用 prefix，每頁 1000；`ETag` [A1][A5]                                     | 沒有（事件通知要走伺服器或 Queue）[A6]                       | 有：`If-Match`／`If-None-Match` [A2][A5]                          | **沒有**：只能 copy ＋ delete，身分不保留 [A4]                       | 可設 CORS，但要 SigV4 金鑰，沒有使用者 OAuth                                     | 沒有「使用者的雲端硬碟」這個概念                                                                     |

## 通用雲端硬碟

### wspc drive

官方文件頁 [K1] 是 Scalar 渲染的，背後的規格是 `https://api.wspc.ai/drive/openapi.json`（`info.version` 0.1.0，標題 `wspc-drive-worker`）[K2]。以下都出自這份 OpenAPI，除非另外標註。

**資料模型。**

- 筆記庫對應到一個 library（`/drive/libraries/{id}`），library 屬於一個 Workspace（org）。
- 檔案項目（entry）有：
  - `id`（`fil_…`）、`path`、`kind`（只有 `"file"`）。
  - `entry_version`：整數，寫入、搬移、刪除都會遞增；例子裡搬移後從 1 變 2。
  - `current_version_id`（`fvr_…`）、`content_sha256`、`size_bytes`、`updated_at`、`deleted_at`。
- `kind` 只有 `file`，沒有目錄項目：目錄只是路徑的一部分，空目錄沒辦法存在（推測，從 schema 推論）。

**1. 整份清單。** `GET /drive/libraries/{id}/manifest`（「List file entries for sync using path/id cursor pagination」）：

- 參數：`limit`、`cursor`、`path_prefix`、`include_deleted`、`deleted_only`、`since_cursor`。
- 回傳：`entries`、`next_cursor`、`latest_cursor`、`resync_required`，以及 library 的 `file_count`、`storage_bytes`。
- 每頁上限：OpenAPI 沒有寫。MCP 工具 `drive_file_list` 的 schema 寫每頁最多 1000 [K5]。

**2. 變更清單。**

- `manifest` 的 `since_cursor` 加上回傳的 `latest_cursor`，是增量同步用的游標。
- `resync_required` 表示游標失效、要全量重列；`include_deleted` 讓刪除以 `deleted_at` 出現。
- 欄位說明很少，游標能保留多久，文件沒寫（未確認）。
- 沒有 longpoll、webhook 或 SSE 的端點，只能輪詢。

**3. 條件式寫入。** `PUT /drive/libraries/{id}/files/content?path=…&expected_entry_version=…`：

- 說明是「Create or update a whole file using optimistic entry version locking」。
- `curl` 範例用 `expected_entry_version=0` 建立新檔，並帶 `x-drive-content-sha256` 標頭。內容雜湊不符時回 `HASH_MISMATCH`。
- 版本不符時回 409 `VERSION_CONFLICT`；額度不足時也是 409。
- 回傳 `result: created | updated | unchanged` 和新的 entry。
- `expected_entry_version` 是選填的。不帶就是無條件寫入，Kushi 應該一律帶上（推測）。
- `GET …/files/content` 在回應標頭裡帶 `x-drive-entry-id`、`x-drive-entry-version`、`x-drive-content-sha256`，讀檔時就拿到版本，不必另外查。

**4. 搬移、刪除、編輯。**

- `POST …/files/move`：body 是 `entry_id`、`from_path`、`to_path`、`expected_entry_version`，四個都必填。
  - 說明是「Move the confirmed entry and version in place. Preserve content and history」。
  - 409 表示確認過的版本已經過時，或目的地已經有東西；文件要求「do not retry with a newer version automatically」。
- `POST …/files/delete`：一樣要 `entry_id` 加 `expected_entry_version`；刪過的再刪回 `unchanged`。
- `POST …/files/edit`：伺服器端的精確字串取代（`old_string`、`new_string`、`replace_all`）。body 裡沒有 `expected_entry_version`。
- 沒有目錄搬移，也沒有批次或跨檔交易：整份 OpenAPI 找不到這類端點。

**5. 瀏覽器直連。**

- 認證：Bearer，可以是 WSPC OAuth 2.1 的 access token 或長效的 API key [K2]。
- OAuth metadata [K3]：
  - 授權端點在 `app.wspc.ai/authorize`。
  - `code_challenge_methods_supported: ["S256"]`，`token_endpoint_auth_methods_supported: ["none"]`，也就是公開用戶端加 PKCE，不需要 client secret。
  - `grant_types_supported` 有 `refresh_token` 和 device code；有 `registration_endpoint`（動態註冊）。
  - `scopes_supported` 只有 `wspc:full`，沒有只限 drive 或只限某個 library 的 scope。
  - token 的有效期沒有寫（未確認）。
- CORS（實測，2026-12-14）[K4]：
  - 對 `manifest` 送 preflight，回 204，`access-control-allow-origin: *`，允許 `Authorization` 與任何標頭，`access-control-expose-headers: *`。
  - token 端點的 preflight 也一樣。
  - 所以 PWA 可以直接呼叫，也讀得到 `x-drive-entry-version` 這類自訂回應標頭。
- 讀寫一致性：每個回應都帶 `x-cb-drive` 這個 consistency bookmark，下一次請求帶回去，才保證讀得到自己剛寫的東西。轉接器要記得傳。

**6. 限制。**

- 單檔上限 100 MiB（`FILE_TOO_LARGE`，413）。
- library 有檔案數與容量的上限（`LIBRARY_FILE_LIMIT_EXCEEDED`、`LIBRARY_STORAGE_LIMIT_EXCEEDED`），數字沒公開。
- 超過速率限制回 429 `RATE_LIMITED` 並帶 `Retry-After`，數字沒公開。
- 沒有一次讀多個檔案的端點。最接近的是 `POST /drive/export`：整個 Workspace 匯出成一個非同步產生的 Export Package，包含每個檔案的目前版本。它一次只能有一個進行中的工作，完成 7 天後刪除，而且「not a point-in-time snapshot」，不適合當同步的首次下載（推測）。

**7. 版本歷史與還原。**

- `GET …/files/history` 由新到舊列出保留的版本。
- `POST …/files/restore` 在 entry ID、路徑、`expected_entry_version` 都還相符時，還原保留的內容。
- `POST …/files/restore-deleted` 可以把刪掉的檔案救回來。
- 保留期間看 `GET /drive/version-retention`：`selected` 可以是 30、90、180、365 天或永久，`effective` 另外還有 `7_days`，`source` 有 `free`、`paid_default`、`paid_selected`。免費方案的實際保留期很可能是 7 天，但文件沒有明說（推測）。

**8. 搜尋。** `GET /drive/libraries/{id}/search` 可以搜 library 裡的文字。依 [ADR 0006](../adr/0006-link-suggestions-search-an-in-memory-file-list.md)，打字的路徑不用它。

### Dropbox

規格讀的是官方的 `files.stone` [D1]。

**1. 整份清單。**

- `list_folder` 帶 `recursive: true` 會列出所有子資料夾。`limit` 介於 1–2000，只是近似值；`has_more` 時用 `list_folder/continue` 續列。
- `FileMetadata` 有 `id`、`rev`（「can be used to detect changes and avoid conflicts」）、`content_hash`、`server_modified`、`size`。
- 文件說 `client_modified` 不該拿來判斷檔案有沒有變。

**2. 變更清單。**

- 同一個 cursor 拿去 `list_folder/continue`，就只拿到之後的變更，刪除以 `DeletedMetadata` 表示；cursor 失效時回 `reset`。
- `list_folder/longpoll` 不需要 token（`auth = "noauth"`），`timeout` 30–480 秒，回 `changes` 與 `backoff`，文件說主要給 client-side app 用 [D1]。
- webhook 需要自己的伺服器 [D8]。
- 官方 HTTP 文件有一節講瀏覽器的 CORS preflight：把參數放進 URL、把 Content-Type 設成 `text/plain; charset=dropbox-cors-hack` 來避開 preflight [D2]。社群說法：有人回報瀏覽器改寫這個 Content-Type 而拿到 400。iOS Safari 上 longpoll 好不好用，未確認。

**3. 條件式寫入。**

- `WriteMode.update(rev)`：「Overwrite if the given "rev" matches the existing file's "rev"」[D1 L428–L486]。
- 衝突時看 `autorename`：
  - `autorename = true`：另存成「conflicted copy」。
  - `autorename = false`：回 `path/conflict/...` 錯誤。
- `strict_conflict = true` 時，即使既有的檔案已經被刪除，或內容相同，也一律算衝突。

**4. 搬移。**

- `move_v2` 可以搬檔案或資料夾 [D1 L2696]。
- `id` 在搬移後保留：`list_revisions` 的 `mode=id` 可以跨改名取回修訂，所以歷史也跟著走。
- `move_batch_v2` 對每個項目各自回報結果，不是原子的 [D1 L2609]。

**5. 瀏覽器與 OAuth。**

- 官方 JS SDK 支援 PKCE。沒有 client secret 時用 `code_verifier` 換 token；`tokenAccessType: 'offline'` 會發短效 access token 加 refresh token，refresh 不需要 secret [D3][D4]。
- 短效 token 的確切秒數，本次未確認。
- App folder 權限也能用全部 API，但只看得到 `/Apps/<app>/`；要打開使用者放在別處的筆記庫，就得用 Full Dropbox [D1][D5]。
- 開發中的 app 最多連 500 位使用者，滿 50 位後兩週內要申請 production [D5]。

**6. 限制與批次讀取。**

- `upload` 單次 150 MB，更大的用 upload session。
- `download_zip` 可以把整個資料夾打成 zip 下載：資料夾小於 20 GB、少於 10,000 個檔案 [D1 L2749]。這很適合首次下載整個筆記庫的文字。
- 超過速率限制回 429 加 `Retry-After`，數字不公開 [D6]。

**7. 版本歷史。** `list_revisions`／`restore`；保留期依方案是 30 天或 180 天 [D7]。

### Google Drive

規格讀的是 v3 與 v2 的 discovery 文件（revision 20261208）[G1][G2]。

**1. 整份清單。**

- `files.list` 的 `'ID' in parents` 只比對直接的父資料夾，官方指南要你自己逐層走 [G3]。
- 替代做法：不加 parents 條件，把使用者看得到的所有檔案連同 `parents` 列出來，在用戶端組成樹（推測）。
- `pageSize` 上限 1000；要加 `trashed=false`，不然垃圾桶裡的也會列出來。
- 版本欄位：`version`（「monotonically increasing」）、`modifiedTime`、`md5Checksum`、`headRevisionId`（後兩個只適用二進位檔）。
- v3 的 File 沒有 `etag`，v2 有 [G1][G2]。

**2. 變更清單。**

- `changes.getStartPageToken` 加 `changes.list`，範圍是整個帳號或某個 shared drive，沒有「只看某個資料夾」的參數 [G1]。
- `changes.watch` 要一個有效憑證的 HTTPS 伺服器端點 [G4]，純 PWA 只能輪詢。

**3. 條件式寫入：沒有。**

- v3 的 `files.update` 沒有任何條件參數 [G1]。
- 官方文件沒有說 v3 接受 `If-Match`。社群說法：Google 開發者論壇有人問、沒有官方回答。
- 只能「先讀 `version` 再寫」，中間有競態。這對「Obsidian 同時開著同一個筆記庫」的使用方式是致命的（推測）。

**4. 搬移。**

- `files.update` 加 `addParents`／`removeParents` 搬位置，改 `name` 就是改名，ID 不變，資料夾整棵跟著走 [G1]。
- batch request 每批最多 100 個，伺服器「may execute in any order」，不是交易，也不支援媒體的上傳與下載 [G5]。

**5. 瀏覽器與 OAuth。**

- Google Identity Services 的 token model 只發 access token，不發 refresh token，過期要使用者再點一次 [G6]。
- code model 要後端拿 code 換 token [G7]。
- 社群說法：「Web application」類型的用戶端即使用 PKCE，token 端點仍要 client secret。
- 純前端的實際結果：access token 約一小時，之後要再彈出授權視窗。

**6. Scope：打開既有筆記庫的最大障礙。**

- `drive` 與 `drive.readonly` 是 restricted scope。要通過驗證，每 12 個月要做一次第三方的 CASA 安全評估，費用由開發者付給評估機構 [G8]。
  - 另一份官方文件說只有在伺服器上儲存或傳輸 restricted 資料時才需要評估 [G9]，兩者有出入；純前端能不能免評估，未確認。
- `drive.file` 是 non-sensitive。它只涵蓋 app 自己建立的檔案，以及使用者用 app 開啟、或透過 Google Picker 選給 app 的檔案 [G10]。
  - Picker 可以選資料夾（`setSelectFolderEnabled`）[G11]，但選了資料夾之後，app 能不能存取裡面既有的檔案，官方文件沒有寫，未確認。社群說法多半是「不能」。
  - 幾千個檔案不可能叫使用者一個一個選。所以只用 `drive.file`，很可能只能用 Kushi 自己建立的筆記庫，打不開既有的 Obsidian 筆記庫（推測）。
- 未驗證的 app 用到 sensitive 或 restricted scope 時，最多 100 位使用者 [G12]；測試模式的授權 7 天後過期 [G13]。

**7. 限制、批次讀取、版本歷史。**

- 新專案每分鐘每使用者 325,000 quota units [G14]。
- batch 不支援下載，也沒有 zip 打包，只能逐檔 `alt=media` [G5]。
- 非永久保留的修訂通常保留 30 天，或超過 100 個時提早清除；`keepForever` 每檔最多 200 個 [G15]。

### OneDrive、WebDAV、S3 相容儲存（簡短）

**OneDrive（Microsoft Graph）。**

- 對資料夾呼叫 `delta` 會回整棵子樹，最後一頁帶 `@odata.deltaLink`，下次用它只拿變更 [M1]。
- 項目有 `eTag`（metadata 加內容）與 `cTag`（只看內容）[M2]。
- `createUploadSession` 帶 `If-Match`，不符時回 412 [M3]；simple PUT 的 `If-Match` 是否原子，未確認。
- `@microsoft.graph.conflictBehavior` 處理的是檔名衝突，不是內容的版本比對。
- SPA 用授權碼加 PKCE，redirect URI 要登記成 `spa` 才有 CORS [M4]。SPA 的 refresh token 24 小時就過期 [M5]，對手機上「隔幾天才打開一次」的用法不友善（推測）。
- 個人帳號保留最後 25 個版本 [M6]。

**WebDAV。**

- 清單：`PROPFIND` `Depth: infinity` 可以遞迴列出加 `getetag`，但伺服器可以拒絕 infinity 深度 [V1 §9.1]。
- 變更清單：RFC 6578 的 sync-collection 加 sync-token [V2]，各家伺服器對一般檔案的支援度未確認。
- 條件式寫入：`PUT` 帶 `If-Match`，不符回 412 [V3 §13.1.1]。
- 搬移：`MOVE` 可以搬整個集合 [V1 §9.9]。
- CORS 不在規格裡，看伺服器設定。
- Joplin 作者說 WebDAV 沒有 delta、每次都要下載完整的檔案清單，是另做 Joplin Server 的原因之一 [J8]。

**S3 與 Cloudflare R2。**

- 清單：`ListObjectsV2` 用 prefix 列出（不帶 delimiter 就等於遞迴），每頁 1000 筆，每筆有 `ETag` [A1]。
- 條件式寫入：
  - AWS S3 2024 年 8 月起支援 `If-None-Match: *` 與 `If-Match`，失敗回 412 [A2][A3]。
  - R2 的 PutObject 也支援，並且與寫入同一步原子地判斷 [A5]。
- 改名：沒有，只能 copy 加 delete，物件身分不保留。`RenameObject` 只給 S3 Express One Zone 的 directory bucket [A4]。
- 變更清單：沒有；事件通知要經過伺服器或 Queue [A6]。
- 認證要 SigV4 金鑰，沒有給一般使用者的 OAuth。
- R2 不支援 bucket versioning [A5]。

## 別的軟體怎麼用通用雲端硬碟做離線優先的同步

### Remotely Save（Obsidian 外掛）

原始碼固定在 `34db181`（master 最後一次 commit 是 2024-11-10）[RS1]。同步演算法放在 `pro/`，授權是 PolyForm Strict（只能看）。

- **列檔：每次同步都把遠端從頭列一遍。**
  - Dropbox 用 `filesListFolder({recursive: true, limit: 1000})` 加 `continue` 翻頁；cursor 只拿來翻頁，不留給下次用 [RS3]。
  - 一輪同步依序是：列遠端、列本機、讀上次同步的紀錄 [RS4]。
  - 設計文件寫明三個輸入是「local all files / remote all files / local previous succeeded sync history」[RS5]。
- **判斷變更：mtime 加 size，不算 hash。** 兩邊都一樣就當作相同，否則各自跟上次同步的紀錄（prevSync）比，看是哪邊改的 [RS6]。prevSync 用 localforage 存在 IndexedDB 的 `prevsyncrecords` [RS7]。
- **衝突。**
  - 免費版只能選 `keep_newer` 或 `keep_larger`，結果只留一份 [RS8]。
  - 付費的 `smart_conflict`：1 MB 以下的 Markdown 做三方合併，其他檔案兩份都留 [RS9]。
- **改名：沒有偵測。** 程式裡沒有 rename 的邏輯，改名會變成「刪除舊路徑加新增新路徑」（推測，讀程式碼推論）。
- **本機全量。** Obsidian 本來就把整個筆記庫放在本機；也沒有「只列不下載」的模式。「Skip Large Files」是整個跳過，不是之後用到再抓 [RS2]。

### Joplin

原始碼固定在 `24c86e8` [J1]。

- **離線優先、本機全量。** 規格說「data is saved locally on the device」；筆記全部在本機的 SQLite，同步狀態記在 `sync_items` 表 [J2]。
- **列遠端。**
  - Dropbox 用 `list_folder/continue`，並把 cursor 存起來下次用 [J3]。
  - Joplin Server 用自己的 `/delta?cursor=` [J4]。
  - WebDAV、S3、OneDrive 走 `basicDelta`：每次把整個遠端目錄列一遍，再跟本機的 ID 清單比對；超過 90% 會被刪時有保險擋下 [J5]。
  - 原始碼的註解自己說這招「Very inefficient but that's the only possible workaround」[J6]。
- **遠端格式不是給人讀的。** 每個項目在遠端是一個 `<32 位 hex>.md`，內容是 title、body 加上 metadata 行，附件在 `.resource/`。所以 Joplin 的同步目標不能同時當 Obsidian 的筆記庫用 [J9]。
- **附件可以按需下載。** `sync.resourceDownloadMode` 有 `always`（預設）、`manual`、`auto`（打開筆記時才下載）[J7]。官方說明：「These options should help saving disk space and network bandwidth, especially on mobile」[J10]。
- **為什麼另做 Joplin Server**（作者 laurent22 的官方 news，2021-01-05）[J8]：
  - 比 Nextcloud／WebDAV「much faster and resource efficient」，因為 WebDAV「doesn't support delta sync…, which means the complete file list needs to be downloaded before syncing」。
  - Joplin Server 不需要鎖。
  - 長期目標是分享與協作。

### Logseq

- **檔案版。**
  - 官方的 Logseq Sync 是付費、端對端加密的自家服務 [L1]。
  - 官方明確警告：「**Do not** use this feature with any other third party sync service like iCloud, Syncthing, or Dropbox」[L1]。
  - 官方的跨裝置同步頁說，任何檔案同步服務都能用，但「you can only have one device use the data at a time」[L2]。
- **DB 版。**
  - 改成自家伺服器、以交易為單位的即時同步（RTC），端對端加密，可以自架 [L3]。
  - README 標 DB 版是 beta、RTC 是 alpha [L5]。
  - 圖譜資料整份在本機 SQLite。桌面版在背景補齊所有資產；渲染時發現資產不存在，也有下載的路徑 [L4]。後者是讀原始碼推論的，官方文件沒寫。

### Obsidian Sync 與 Obsidian 對第三方同步的說法

obsidian-help 固定在 `dfcde45`。

- **官方對第三方同步的說法** [O1]：
  - iOS 上只建議 Obsidian Sync 與 iCloud；Dropbox、Google Drive、OneDrive 在 iOS「aren't officially supported」。
  - FAQ 原文：「Unlike some note-taking apps that access one file at a time, Obsidian requires access to the entire vault for its features (e.g., updating links when renaming a file)」。
  - 檔案被 Files On-Demand 或 Optimize Mac Storage 卸載到雲端時，「Obsidian can't access them」。
- **為什麼是自家服務：沒有找到官方直接說明動機的文字（未確認）。** 最接近的是「most straightforward and officially supported」與「A local copy remains on your devices at all times」[O1]。
- **衝突** [O2]：
  - Markdown 用 diff-match-patch 合併，其他檔案是最後修改的贏。
  - 1.9.7 起可以改成產生衝突檔。
- **選擇性同步** [O3]：
  - 可以依檔案類型或資料夾排除，被排除的東西在那台裝置上就完全不同步。沒有「列出來但先不下載」。
  - Sync 的 FAQ 說，被系統卸載到雲端的檔案會被當成已刪除 [O4]。
- **版本歷史**：Standard 方案保留 1 個月，Plus 方案保留 12 個月 [O5]。

### 本機全量還是按需

| 軟體／方案                       | 筆記文字在本機     | 附件在本機                         | 只列不下載、用到才抓   | 怎麼列遠端                                    |
| -------------------------------- | ------------------ | ---------------------------------- | ---------------------- | --------------------------------------------- |
| Remotely Save                    | 全部               | 全部（可用大小門檻整個略過）       | 沒有                   | 每次完整遞迴列出；mtime ＋ size 比對 prevSync |
| Joplin（Dropbox、Joplin Server） | 全部（SQLite）     | 預設全部，可設定成按需             | 只有附件               | 原生 delta ＋ 保存的 cursor                   |
| Joplin（WebDAV、S3、OneDrive）   | 全部               | 同上                               | 只有附件               | `basicDelta`：每次完整列出                    |
| Logseq 檔案版 ＋ 任何同步工具    | 全部（純文字檔）   | 全部                               | 沒有                   | 交給同步工具                                  |
| Logseq DB 版 RTC                 | 全部（SQLite）     | 桌面版全部；缺檔時才抓的路徑也存在 | 可能只有資產           | 自家伺服器，以交易為單位                      |
| Obsidian Sync                    | 全部（排除的除外） | 同左                               | 沒有                   | 自家服務，細節未公開                          |
| Obsidian ＋ iCloud／OneDrive     | 必須全部           | 必須全部                           | 官方要求關掉 on-demand | 交給系統的同步程式                            |

沒有一個軟體對筆記本文做按需下載。有按需下載的都是附件，而且是可以選擇的。

## 瀏覽器本機快取的限制

WebKit 的部落格與 Safari release notes 本次只讀到摘錄，標「〔摘錄〕」。MDN、web.dev、WHATWG 讀的是 GitHub 上的原始檔。

**容量。**

- Safari 17 起（iOS 17、macOS Sonoma）[B1][B2〔摘錄〕]：
  - 瀏覽器 app：每個 origin 最多約磁碟總容量的 60%，所有 origin 合計 80%。
  - 加到主畫面的 web app：和瀏覽器 app 相同。
  - WKWebView：每個 origin 約 15%。
  - IndexedDB、Cache API、OPFS 共用同一份配額；超過時寫入直接丟 `QuotaExceededError`。
- Chrome（含 Android）：每個 origin 最多磁碟總容量的 60%，整個瀏覽器 80% [B1][B4]。
- 幾千篇 Markdown（數十 MB）遠在配額內。真正會碰到的是裝置剩餘空間不足（推測）。

**清除（eviction）。**

- 規格與各瀏覽器都是整個 origin（bucket）一起清，不會只清一部分 [B1][B8]。
- best-effort 的資料在儲存壓力下可以被清，persistent 的只有使用者能清 [B8]。
- Safari 17 會在超過總配額、系統儲存壓力，或網站一段時間沒用時清除；清除當下有開著的頁面或 persistent 模式的 origin 不清 [B2〔摘錄〕]。
- ITP 的「7 天沒互動就刪除 script 可寫的儲存」：
  - 用 Safari 分頁開的網站適用 [B3〔摘錄〕]。
  - 加到主畫面的 web app 有自己的使用天數計數，使用 app 就會重置 [B3〔摘錄〕]。web.dev 也寫這條規則「does not apply to installed PWAs」[B4]。
  - 主畫面的 web app 和 Safari 分頁的儲存不共用 [B4]。
- Chrome 依 LRU 從最久沒用的 origin 整個清 [B1][B4]。

**`navigator.storage.persist()`。**

- Safari 15.2 起有 [B6]。Safari 不跳詢問視窗，用啟發式規則自動決定，「是否以主畫面 web app 開啟」是考量之一 [B2〔摘錄〕][B1]。
- 主畫面 app 是否自動 persisted：未確認。
- WebKit bug 271401 回報 Safari 17 的 `persist()` 一律回傳 false，目前狀態未確認 [B11]。
- Chrome 不跳視窗：網站被判定為重要就自動核准。依據是 site engagement、是否已安裝或加入書籤、是否授予通知權限 [B5]。

**API 可用性。**

- `showDirectoryPicker` 在 Safari（含 iOS）不支援 [B7]，這是手機只能用遠端模式的原因（[ADR 0001](../adr/0001-start-from-an-obsidian-compatible-file-base.md)）。
- OPFS 在 Safari／iOS 的支援：
  - `navigator.storage.getDirectory()`：15.2 起。
  - `createSyncAccessHandle()`：15.2 起，只能在 dedicated worker 用。
  - `createWritable()`：Safari 26 起 [B10][B12〔摘錄〕]。所以要支援 iOS 17–18，寫入 OPFS 得在 worker 裡用 sync access handle，或改用 IndexedDB 存 Blob（推測）。
- Storage Buckets API（為不同資料設定不同的持久性）只有 Chromium 122 起有，Safari 不支援 [B9]。

**對 Kushi 的意義（推測）。**

- 本機快取放得下全文，但在 iOS 上不能假設它永遠在。
- 未同步的變更要盡快推上去；`persisted()` 是 false 時，在介面上讓使用者知道。
- 整個 origin 被清空時，要能從遠端重建，最壞也只掉「還沒推上去的」變更。

## 自建遠端儲存（簡短）

如果 Kushi 自己做後端（例如 Cloudflare Worker 加上 R2 或 Durable Objects，部署面見 [Cloudflare 那份研究](2026-12-frontend-architecture-on-cloudflare.md)），以下都是推測。

**比通用硬碟多得到的。**

- **伺服器端的索引。** 反向連結、全文搜尋、`[[ ]]` 的被連結清單，都可以在伺服器上維護，手機不必自己建。
- **原子的多檔改寫。** 一個 Durable Object 管一個筆記庫，就能把「搬移加改寫 N 篇連結」當成一筆交易。這是通用硬碟都做不到的。
- **即時推播。** WebSocket 或 SSE，不必輪詢。
- **合適的同步協定。** 像 Joplin Server 那樣直接給 delta 與 cursor [J8]，或像 Logseq RTC 那樣以操作為單位同步 [L3]。

**代價。**

- 要自己負責儲存的可靠性、備份、帳號、費用與資安。這違反「從 client side 開始」的原則，至少不是 M2 該做的。
- 會失去「同一個筆記庫，電腦上用 Obsidian 打開」。這要看情況：
  - 如果後端的儲存是 Kushi 獨有的，使用者的電腦上就沒有那個目錄，Obsidian 打不開。除非另外做一個「把 Kushi 後端同步到本機目錄」的工具，也就是自己做一套 Obsidian Sync。
  - 如果後端只是「通用硬碟前面的一層索引與交易服務」，檔案仍然放在 wspc drive 或 Dropbox，Obsidian 就照樣能透過既有的同步工具打開。但這一層的交易只對經過它的寫入有效，Obsidian 直接寫硬碟時它管不到。

**折衷：通用硬碟當儲存，Kushi 的索引放在筆記庫的 `.kushi/`。**

- 符合 ADR 0001「Kushi 自己的資料放在 `.kushi/`、索引只是快取」的立場。
- 換一台裝置時，可以先下載一份索引（例如每篇筆記的 `content_sha256` 與它連出去的連結），只重新解析雜湊不同的筆記，不必全部重讀。
- 限制是索引永遠可能過時（Obsidian 或 Agent 在外面改了檔案），所以只能當「先顯示、再核對」的快取，不能當真相。
- 它省下的是解析與下載的時間，省不掉「整份清單加版本」這個前提。

## 第一次鏡像要多久（估算）

用[上一份研究](2026-12-vault-file-discovery.md#筆記庫的規模)量的同一個筆記庫，2026-12-14 重新算一次，只記數字。

| 項目                          | 數量                                                                     |
| ----------------------------- | ------------------------------------------------------------------------ |
| 筆記（`.md`）                 | 4,323 篇，共 11.6 MB；中位數 1.5 KB，P90 4.9 KB，P99 22 KB，最大 94 KB   |
| 筆記的大小分布                | 1 KB 以下 1,035 篇；1–10 KB 3,099 篇；10–100 KB 189 篇；100 KB 以上 0 篇 |
| 全部筆記接起來 gzip 之後      | 4.1 MB                                                                   |
| 其他檔案                      | 1,858 個，共 503 MB（PDF 228 MB、PNG 161 MB、JPG 67 MB）；中位數 44 KB   |
| 全部檔案（`manifest` 要列的） | 6,181 個；每頁 1,000 筆的話是 7 頁                                       |

到 `api.wspc.ai` 的往返（實測，從調查用的 VM，不帶帳號，抓 `openapi.json` 五次）：TCP 連線 3–14 毫秒，第一個 byte 0.26–0.52 秒，走 HTTP/2。

估算（推測）：

- **瓶頸是請求數，不是流量。** 全部筆記才 11.6 MB（壓縮後 4 MB），一般的手機網路幾秒就傳完。wspc drive 沒有一次讀很多檔案的 API，所以要發 4,323 個 GET。
- 假設每個 GET 0.3 秒（照上面的第一個 byte 時間估，沒有用帳號實測）：
  - 依序下載：約 22 分鐘。
  - 同時 16 個：約 80 秒。
  - 同時 32 個：約 40 秒。速率限制的數字不明（見〈尚未確認〉），會不會撞到 429 要實測。
- **有批次或打包下載的服務快很多。** Dropbox 的 `download_zip` 一個請求拿全部筆記，主要成本變成約 4 MB 的傳輸 [D1]。wspc drive 如果有類似的端點（一次取回多個檔案，或整個 library 打包），第一次鏡像可以從一分鐘左右降到幾秒。
- **第一次之後很便宜。** 之後用 `since_cursor` 只拿有變更的檔案，一天的寫作通常只有幾篇到幾十篇。
- **附件不進鏡像是必要的。** 503 MB 是筆記的 43 倍，要每台手機都下載一份不合理；用到才抓。

## 對 Kushi 的建議

以下都是推測，根據上面的一手資料。

### 遠端模式要不要全文鏡像

**要：本機鏡像全部的 Markdown 文字，其他檔案只存清單與版本，用到才抓。**

- M1 的功能已經假設手上有全部筆記：
  - 連結建議要整份檔案清單（[ADR 0006](../adr/0006-link-suggestions-search-an-in-memory-file-list.md)）。
  - 連結解析要整份清單（[ADR 0007](../adr/0007-resolve-links-shortest-path-first.md)）。
  - #20 要讀過所有筆記的文字。
  - M3 的反向連結與全文搜尋也一樣。
- 離線時要能編輯任何一篇，也要能改名。改名就會碰到所有連過來的筆記。
- 調查的軟體全部這樣做，Obsidian 官方給的理由正好是改名時更新連結 [O1]。
- 文字小：上一份研究量到的筆記庫，全部讀一遍只要 1.4 秒（本機）。遠端的首次下載，在 Dropbox 可以用 `download_zip` 一次拿 [D1]；在 wspc drive 只能逐檔 GET，要同時發多個請求，並注意 429。
- 圖片、PDF 等不放進鏡像：只在清單裡記路徑、大小、版本，顯示時才下載，放在可以被清掉的快取裡。這跟 Joplin 的 `auto` 模式相同 [J7]。
- 本機的鏡像是快取，不是唯一的副本。未同步的變更另外記在一個待送清單（outbox）裡，盡快推上去（見上一節）。

### 通用硬碟的轉接器需要哪些最低能力

**必要：**

1. **整份檔案清單加每檔版本**，用少數幾次請求拿到，不必一層一層列。版本要是伺服器給的、每次變更都會變的值，例如 `entry_version`、`rev`、`eTag` 或內容雜湊；不能只靠 mtime。這也是 ADR 0006 已經寫下的要求。
2. **伺服器端原子的條件式寫入**：只在版本沒變時寫入，以及「只在不存在時建立」。這對應 `Vault.writeNote` 的 `expected` 與 `createNote` 的 `AlreadyExists`。沒有這一點，Obsidian 同時開著同一個筆記庫時就會默默覆蓋別人的修改。
3. **從瀏覽器直接呼叫**：CORS 加上不需要 client secret、能更新 token 的 OAuth（PKCE ＋ refresh token）。iPhone 上的 PWA 沒有自己的伺服器可以靠。

**強烈建議：**

4. **變更清單（cursor）**：不必每次重列整份。Joplin 另做 Server 的主要理由就是這個 [J8]。
5. **伺服器端搬移**，保留檔案身分與歷史。沒有的話只能「建新檔加條件式刪舊檔」，歷史會斷。

**各服務對照：**

| 服務         | 1 清單＋版本 | 2 條件式寫入   | 3 瀏覽器直連                  | 4 變更清單 | 5 搬移        | 判定                                              |
| ------------ | ------------ | -------------- | ----------------------------- | ---------- | ------------- | ------------------------------------------------- |
| wspc drive   | ✓            | ✓              | ✓                             | ✓          | ✓（只有檔案） | 合格，M2 的第一個                                 |
| Dropbox      | ✓            | ✓              | ✓                             | ✓          | ✓             | 合格                                              |
| OneDrive     | ✓            | 大致（待確認） | 勉強（refresh token 24 小時） | ✓          | ✓             | 有條件合格                                        |
| WebDAV       | 看伺服器     | ✓              | 看伺服器                      | 看伺服器   | ✓             | 只適合使用者自己架、能設 CORS 的伺服器            |
| S3／R2       | ✓            | ✓              | ✗（金鑰）                     | ✗          | ✗             | 不適合當使用者的硬碟；可以當 Kushi 自己後端的儲存 |
| Google Drive | 部分         | ✗              | 勉強（無 refresh token）      | ✓          | ✓             | 不合格                                            |

**對 `Vault` 介面的影響。**

- `FileVersion` 現在是 `modifiedAt` 加 `size`，遠端要換成伺服器給的版本。介面可能要讓版本變成轉接器自己定義、不透明的值，`core` 只拿來比相等。
- 遠端要另外加 `move` 與 `delete`，兩者都帶預期版本。
- 轉接器還要負責 `x-cb-drive` 這類一致性標記。

### 對 #20（改名時改寫連結）的影響

- **找出誰連過來：讀本機的鏡像，不走網路。** 有全文鏡像，就跟本機模式一樣在本機掃一遍，或之後用索引。改名在離線時也能做。不要依賴 wspc drive 的伺服器端搜尋：離線時不能用，結果也不保證是最新的。
- **寫回去：沒有跨檔交易，只能分步做。**
  1. 條件式搬移被改名的筆記。wspc drive 的 `move` 要帶 `entry_id` 與 `expected_entry_version`；Dropbox 的 `move_v2` 本身不比對版本，要先確認 `rev`。
  2. 逐篇條件式改寫連過來的筆記，每篇帶它自己的預期版本。
  3. 每一步成功後才從待送清單移除。
- **中途失敗。**
  - 離線、429 或當掉時，待送清單裡留著還沒改的筆記，恢復後接著做。這段時間其他裝置上會暫時看到壞掉的連結。這是通用硬碟的固有限制，連 wspc drive 也一樣。
- **某篇遇到版本衝突，也就是那篇在外面被改過。**
  - 連結改寫是機械性的。可以重新讀那篇的新版本，在新版本上重做一次改寫，再條件式寫入，不必走衝突副本。
  - 只有在新版本裡找不到原本的連結，或重試多次仍失敗時，才交給使用者。
  - wspc drive 的 `files/edit`（伺服器端字串取代）看起來適合這件事，但它不帶預期版本，而且離線時不能用。所以仍以「在本機改、條件式整檔寫入」為主。
- **搬移目錄。** wspc drive 沒有目錄搬移，搬一個有 N 個檔案的目錄就是 N 次 `move`，同樣要放進待送清單、可以中途接續。
- **如果之後真的需要原子的改名，那是自建後端（或 Durable Objects 那一層）的理由之一。** 不是 M2 的理由。

## 尚未確認

- wspc drive：
  - `manifest` 的 `limit` 上限（MCP schema 寫 1000，OpenAPI 沒寫）。
  - `since_cursor` 能保留多久。
  - OAuth access token 與 refresh token 的有效期。
  - 速率限制的數字。
  - 免費方案的實際保留期是否為 7 天。
- Google Drive：
  - 用 Picker 選資料夾後，`drive.file` 是否涵蓋裡面既有的檔案，需要實測。
  - v3 是否接受 `If-Match`。
  - 純前端使用 restricted scope 是否免 CASA。
- Dropbox：
  - 短效 access token 的確切秒數。
  - longpoll 在 iOS Safari 的 CORS 是否可靠。
- OneDrive：simple PUT 加 `If-Match` 是否原子。
- iOS：
  - 主畫面 web app 是否自動 persisted。
  - WebKit bug 271401 是否已修。
  - persistent 模式能不能豁免 ITP。
- Obsidian Sync 為何做成自家服務的官方說法。

## 來源

wspc drive：

- [K1] wspc drive API 文件 — https://api.wspc.ai/drive/docs#description/introduction
- [K2] wspc drive OpenAPI（`wspc-drive-worker` 0.1.0，2026-12-14 下載，SHA-256 `c9bf71a18a5f1962e52f6686beafeaa0ac7d7e16558e16711032371d3c9997a3`）— https://api.wspc.ai/drive/openapi.json （`/drive/libraries/{id}/manifest`、`/files/content`、`/files/move`、`/files/delete`、`/files/edit`、`/files/history`、`/files/restore`、`/drive/version-retention`、`/drive/export`，以及 `info.description` 的錯誤碼表）
- [K3] OAuth authorization server metadata — https://api.wspc.ai/.well-known/oauth-authorization-server
- [K4] 實測，2026-12-14：不帶認證，對 `https://api.wspc.ai/drive/libraries/x/manifest` 與 `https://api.wspc.ai/auth/oauth/token` 送 `OPTIONS` preflight（`Origin: https://example.com`），兩者都回 204、`access-control-allow-origin: *`、`access-control-allow-headers: *,Authorization`、`access-control-expose-headers: *`
- [K5] wspc MCP 工具 `drive_file_list` 的 input schema（`limit` 最多 1000）

Dropbox：

- [D1] dropbox/dropbox-api-spec `files.stone` — https://github.com/dropbox/dropbox-api-spec/blob/7a9780282c5528c952b4679751ac3fa4e6ac193f/files.stone （`WriteMode` L428–L486、`move_batch:2` L2609、`move:2` L2696、`download_zip` L2749、`list_folder` L2845、`list_folder/longpoll` L2892）
- [D2] HTTP API documentation（Browser-based JavaScript and CORS pre-flight requests）— https://www.dropbox.com/developers/documentation/http/documentation
- [D3] dropbox-sdk-js `auth.js` — https://github.com/dropbox/dropbox-sdk-js/blob/197257d814ca528019d0f2291d4c1195ff862d9b/src/auth.js
- [D4] Using OAuth 2.0 with offline access — https://dropbox.tech/developers/using-oauth-2-0-with-offline-access
- [D5] Developer guide — https://www.dropbox.com/developers/reference/developer-guide
- [D6] Performance guide — https://developers.dropbox.com/dbx-performance-guide
- [D7] Version history overview — https://help.dropbox.com/delete-restore/version-history-overview
- [D8] Webhooks — https://www.dropbox.com/developers/reference/webhooks

Google Drive：

- [G1] Drive API v3 discovery 文件 — https://www.googleapis.com/discovery/v1/apis/drive/v3/rest
- [G2] Drive API v2 discovery 文件 — https://www.googleapis.com/discovery/v1/apis/drive/v2/rest
- [G3] Search for files and folders — https://developers.google.com/workspace/drive/api/guides/search-files
- [G4] Notifications for resource changes — https://developers.google.com/workspace/drive/api/guides/push
- [G5] Improve performance（batch）— https://developers.google.com/workspace/drive/api/guides/performance
- [G6] How user authorization works（token model）— https://developers.google.com/identity/oauth2/web/guides/how-user-authz-works
- [G7] Use the code model — https://developers.google.com/identity/oauth2/web/guides/use-code-model
- [G8] Restricted scope verification（CASA）— https://support.google.com/cloud/answer/13463817 、https://support.google.com/cloud/answer/9110914
- [G9] Choose Google Drive API scopes — https://developers.google.com/workspace/drive/api/guides/api-specific-auth
- [G10] `drive.file` 的說明 — https://support.google.com/cloud/answer/13807380
- [G11] Picker `DocsView.setSelectFolderEnabled` — https://developers.google.com/workspace/drive/picker/reference/picker.docsview.setselectfolderenabled
- [G12] Unverified apps — https://support.google.com/cloud/answer/7454865
- [G13] Testing 模式的授權期限 — https://support.google.com/cloud/answer/15549945
- [G14] Usage limits — https://developers.google.com/workspace/drive/api/guides/quotas
- [G15] Manage file revisions — https://developers.google.com/workspace/drive/api/guides/manage-revisions

OneDrive：

- [M1] driveItem: delta — https://learn.microsoft.com/en-us/graph/api/driveitem-delta?view=graph-rest-1.0
- [M2] driveItem resource type — https://learn.microsoft.com/en-us/graph/api/resources/driveitem?view=graph-rest-1.0
- [M3] driveItem: createUploadSession — https://learn.microsoft.com/en-us/graph/api/driveitem-createuploadsession?view=graph-rest-1.0
- [M4] OAuth 2.0 authorization code flow — https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow
- [M5] Third-party cookies and SPAs（refresh token 24 小時）— https://learn.microsoft.com/en-us/entra/identity-platform/reference-third-party-cookies-spas
- [M6] Restore a previous version of a file stored in OneDrive — https://support.microsoft.com/en-gb/office/restore-a-previous-version-of-a-file-stored-in-onedrive-159cad6d-d76e-4981-88ef-de6e96c93893

WebDAV：

- [V1] RFC 4918 HTTP Extensions for WebDAV — https://www.rfc-editor.org/rfc/rfc4918
- [V2] RFC 6578 Collection Synchronization for WebDAV — https://www.rfc-editor.org/rfc/rfc6578
- [V3] RFC 9110 HTTP Semantics — https://www.rfc-editor.org/rfc/rfc9110

S3 與 R2：

- [A1] ListObjectsV2 — https://docs.aws.amazon.com/AmazonS3/latest/API/API_ListObjectsV2.html
- [A2] Amazon S3 now supports conditional writes（2024-08）— https://aws.amazon.com/about-aws/whats-new/2024/08/amazon-s3-conditional-writes/
- [A3] Conditional writes — https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html
- [A4] S3 Express One Zone RenameObject（2025-06）— https://aws.amazon.com/about-aws/whats-new/2025/06/amazon-s3-express-one-zone-atomic-renaming-objects-api/
- [A5] R2 S3 API compatibility — https://developers.cloudflare.com/r2/api/s3/api/
- [A6] R2 event notifications — https://developers.cloudflare.com/r2/buckets/event-notifications/

Remotely Save（`RS = https://github.com/remotely-save/remotely-save/blob/34db181af002f8d71ea0a87e7965abc57b294914`）：

- [RS1] remotely-save/remotely-save `34db181` — https://github.com/remotely-save/remotely-save/tree/34db181af002f8d71ea0a87e7965abc57b294914
- [RS2] 同步方向與 Skip Large Files — RS/src/baseTypes.ts#L131-L136 、RS/docs/sync_algorithm/sync_ignoring_large_files.md
- [RS3] Dropbox 列檔 — RS/src/fsDropbox.ts#L463-L504
- [RS4] 同步流程 step 3–5 — RS/pro/src/sync.ts#L1965-L1995
- [RS5] 演算法 v3 設計 — RS/docs/sync_algorithm/v3/design.md 、RS/docs/sync_algorithm/v3/intro.md
- [RS6] 判斷變更 — RS/pro/src/sync.ts#L776-L797
- [RS7] prevSync 的儲存 — RS/src/localdb.ts#L15-L21 、L209–L212、L448–L478
- [RS8] 免費版衝突處理 — RS/src/baseTypes.ts#L233-L236 、RS/pro/src/sync.ts#L854-L957
- [RS9] `smart_conflict` — RS/pro/src/conflictLogic.ts#L22-L32 、L236–L320；RS/README.md#L166-L172

Joplin（`JP = https://github.com/laurent22/joplin/blob/24c86e8e61fa6523e7a0c9872e7e97b9bb99794e`）：

- [J1] laurent22/joplin `24c86e8` — https://github.com/laurent22/joplin/tree/24c86e8e61fa6523e7a0c9872e7e97b9bb99794e
- [J2] 同步規格 — JP/readme/dev/spec/sync.md#L3 、L21–L23、L37
- [J3] Dropbox delta — JP/packages/lib/file-api-driver-dropbox.js#L68-L95
- [J4] Joplin Server delta — JP/packages/lib/file-api-driver-joplinServer.ts#L93-L130 、JP/readme/dev/spec/server_delta_sync.md#L5-L11
- [J5] `basicDelta` — JP/packages/lib/file-api.ts#L482-L660 ；WebDAV JP/packages/lib/file-api-driver-webdav.js#L92-L98 ；S3 JP/packages/lib/file-api-driver-amazon-s3.js#L195-L201 ；OneDrive JP/packages/lib/file-api-driver-onedrive.ts#L258-L285
- [J6] 「Very inefficient」的註解 — JP/packages/lib/Synchronizer.ts#L1146-L1153
- [J7] `sync.resourceDownloadMode` — JP/packages/lib/models/settings/builtInMetadata.ts#L498-L517
- [J8] Joplin Server 的官方 news（2021-01-05）— JP/readme/news/20210105-153008.md#L18-L33
- [J9] 遠端的檔名與格式 — JP/packages/lib/models/BaseItem.ts#L181-L195 、L468–L512
- [J10] 附件的說明 — JP/readme/apps/attachments.md#L11-L13

Logseq：

- [L1] Logseq Sync — https://github.com/logseq/docs/blob/90ca0d224c44e57d75bba75d2cc83f4aef46dae5/pages/Logseq%20Sync.md#L11-L29
- [L2] How to sync your Logseq graph across devices — https://github.com/logseq/docs/blob/90ca0d224c44e57d75bba75d2cc83f4aef46dae5/pages/How%20to%20sync%20your%20Logseq%20graph%20across%20devices.md#L1-L3
- [L3] DB version 說明（RTC）— https://github.com/logseq/docs/blob/90ca0d224c44e57d75bba75d2cc83f4aef46dae5/db-version.md#L442-L457
- [L4] 資產下載 — https://github.com/logseq/logseq/blob/3b050dfb7e84d8ad3acdcfd0aa95fc7dcd3eebb8/src/main/frontend/worker/sync/assets.cljs#L563-L589 ；渲染時下載 https://github.com/logseq/logseq/blob/3b050dfb7e84d8ad3acdcfd0aa95fc7dcd3eebb8/src/main/frontend/components/block.cljs#L1176-L1186
- [L5] README — https://github.com/logseq/logseq/blob/3b050dfb7e84d8ad3acdcfd0aa95fc7dcd3eebb8/README.md#L69-L73

Obsidian（`OH = https://github.com/obsidianmd/obsidian-help/blob/dfcde45808a911f65e64de4337eb9d479a8d51bc/en`）：

- [O1] Sync your notes across devices — OH/Getting%20started/Sync%20your%20notes%20across%20devices.md （L35–L37、L63–L65、L105、L185–L202、L228–L234）；線上版 https://obsidian.md/help/sync-notes
- [O2] Troubleshoot Obsidian Sync — OH/Obsidian%20Sync/Troubleshoot%20Obsidian%20Sync.md#L15-L41
- [O3] Sync settings and selective syncing — OH/Obsidian%20Sync/Sync%20settings%20and%20selective%20syncing.md#L55-L105
- [O4] Obsidian Sync FAQ — OH/Obsidian%20Sync/Frequently%20asked%20questions.md#L61-L67
- [O5] Version history — OH/Obsidian%20Sync/Version%20history.md#L67

瀏覽器儲存：

- [B1] MDN：Storage quotas and eviction criteria — https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria （讀 https://github.com/mdn/content/tree/82af44b9ea97075586a32b79a8c6677b937f3e99 的原始檔）
- [B2] WebKit：Updates to Storage Policy〔摘錄〕— https://webkit.org/blog/14403/updates-to-storage-policy/
- [B3] WebKit：Full Third-Party Cookie Blocking and More〔摘錄〕— https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/
- [B4] web.dev：Storage for the web — https://web.dev/articles/storage-for-the-web （讀 https://github.com/GoogleChrome/web.dev/tree/a64d870f59c25431bbedf0ef06aa635072c43a2e 的原始檔）
- [B5] web.dev：Persistent storage — https://web.dev/articles/persistent-storage
- [B6] browser-compat-data `api/StorageManager.json` — https://github.com/mdn/browser-compat-data/blob/5ffb51db7fe9e202154b881da5238a33c9cdb482/api/StorageManager.json
- [B7] browser-compat-data `api/Window.json`（`showDirectoryPicker`）— https://github.com/mdn/browser-compat-data/blob/5ffb51db7fe9e202154b881da5238a33c9cdb482/api/Window.json
- [B8] WHATWG Storage Standard — https://storage.spec.whatwg.org/ （讀 https://github.com/whatwg/storage/blob/115691c5158395b89063dee09278703f10494171/storage.bs ）
- [B9] Chrome for Developers：Storage Buckets API — https://developer.chrome.com/docs/web-platform/storage-buckets
- [B10] browser-compat-data `FileSystemFileHandle.json`、`FileSystemSyncAccessHandle.json`、`FileSystemWritableFileStream.json` — https://github.com/mdn/browser-compat-data/tree/5ffb51db7fe9e202154b881da5238a33c9cdb482/api
- [B11] WebKit bug 271401（`persist()` 一律回傳 false）— https://bugs.webkit.org/show_bug.cgi?id=271401
- [B12] Safari 26 release notes〔摘錄〕— https://developer.apple.com/documentation/safari-release-notes/safari-26-release-notes
