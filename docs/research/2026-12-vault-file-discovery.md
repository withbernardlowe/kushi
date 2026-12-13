# 研究：筆記軟體怎麼掌握筆記庫裡的檔案

調查日期：2026-12-13。目的：在決定 Kushi 要不要做「目錄樹只列看得到的部分」或「筆記名稱索引」之前，先看別的筆記軟體與編輯器怎麼知道筆記庫裡有哪些檔案、怎麼跟上外部的變更。見 [issue #68](https://github.com/yurenju/kushi/issues/68)。

來源規則：只用一手來源，也就是官方文件、原始碼（連結固定在調查當天的 commit）、規格、開發者本人的公開說明。論壇上身分無法確認的人的說法標「社群說法」，我自己的推論標「推測」。來源編號見文末。

## 結論摘要

- **M1 不做索引，也不改成「目錄樹只列看得到的部分」。** M1 本來就需要筆記庫裡所有筆記的名稱：輸入 `[[` 時要自動完成，改名時要改寫連結（#20），Obsidian 的連結也要用名稱解析。所以只列看得到的部分，省不掉整棵走一遍。而且回到 Kushi 時的重列已經在背景進行，舊的目錄樹會一直顯示到新的列好為止。
- **要做的只有一件小事：`listTree` 改成同時走訪多個目錄。** 在一個實際的筆記庫（約 6,700 個項目）上，File System Access 依序走完整棵要約 1.0 秒，同時走只要 0.35 秒，而且不必改任何模型。
- **讀完所有筆記，依序要 12.5 秒，一次讀 16 篇是 1.4 秒。** 這是建一個含連結的索引的下限。#20 改名時要找出哪些筆記連到這篇，用一次讀 16 篇的方式全部讀一遍，在 M1 是可以接受的做法，不必先做索引。
- **別人的做法也支持這個方向。** 有持久索引的軟體（Obsidian、Logseq、Zettlr、Foam）每次開啟還是會把所有檔案列一遍，索引只省下解析的時間。只列看得到的部分的軟體（VS Code）本身不處理筆記之間的連結。真正需要索引，是 M3 的反向連結與全文搜尋。
- `FileSystemObserver` 只能讓變更更快出現，不能取代重列。它只在 Kushi 開著時有效，而且會用 `unknown` 告訴你漏了事件。

## 各軟體的做法

### 比較表

| 軟體                           | 1. 啟動時怎麼知道有哪些檔案                                                                                                                     | 2. 怎麼得知外部變更                                                                                             | 3. 索引放什麼、存哪、何時重建                                                                                                                    | 4. 目錄樹                                                   | 5. 大型筆記庫的效能問題與處理                                                                                              |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **Obsidian**（桌面版）         | 兩者都有：每次載入筆記庫都把所有檔案列進記憶體（對每個檔案發 `create` 事件），再搭配上次存在 IndexedDB 的中繼資料快取                           | 持續監看（桌面版）；網路磁碟不支援；另有手動「重建快取」按鈕                                                    | 每篇筆記的連結、嵌入、標籤、標題、區段、清單項目、frontmatter，加上全庫的已解析／未解析連結表；存在 IndexedDB；手動重建，或 2MB 以上的檔案不索引 | 整個筆記庫的檔案物件都在記憶體裡；畫面怎麼渲染沒有公開說明  | 多次針對大型筆記庫修正（快取改存 IndexedDB、大檔不索引、檢視延遲載入）；仍有「每次啟動都重新索引」的回報                   |
| **Logseq**（檔案圖譜，0.10.x） | 兩者都有：先從 IndexedDB（網頁版）或 `~/.logseq/graphs/*.transit`（桌面版）還原整個資料庫，再讀過所有檔案的內容，跟資料庫比對                   | 桌面版用 chokidar 持續監看；網頁版（File System Access）不監看，只能手動按「Refresh」，或啟動時比對             | 整個圖譜解析成 Datascript 資料庫（頁面、區塊、連結、屬性、檔案內容與 mtime）；手動「Re-index」重建                                               | 沒有目錄樹，頁面列表來自資料庫                              | 官方承認大型圖譜效能差，是改做 DB 版（SQLite，網頁版放 OPFS）的原因之一；網頁版的 File System Access 支援已在 2025-05 移除 |
| **SilverBullet**               | 伺服器端：記憶體裡的檔案列表，由 watcher 維持，最多 60 秒重走一次；用戶端：IndexedDB 裡有整個空間的本機副本與索引，每輪同步都拿完整檔案列表比對 | 伺服器用 OS watcher（`notify`）透過 SSE 推給用戶端，加上用戶端輪詢（20 秒，realtime 正常時 60 秒）當後備        | 物件索引（頁面、標題、任務、清單項目、標籤、關係）；存在用戶端的 IndexedDB；每個用戶端第一次開啟時從頭建，之後增量；`Space: Reindex` 手動重建    | 從索引一次取出全部頁面組成；只渲染畫面附近的列（2.12.0 起） | 2.12.0 針對「數萬頁」的空間：伺服器改用記憶體檔案列表、目錄樹只渲染可見的列、首次同步不再越來越慢                          |
| **VS Code**（含 vscode.dev）   | 不建持久索引：檔案總管從根目錄開始，只列展開的目錄；快速開啟每次打開時用 ripgrep 重列整個工作區                                                 | 桌面版用 parcel watcher 遞迴監看；網頁版用 `FileSystemObserver`（瀏覽器支援時）；另外視窗取得焦點時重整檔案總管 | 沒有持久的檔名索引；快速開啟的結果只快取到這次選單關閉為止                                                                                       | 展開時才載入（`fetchChildren`）                             | Linux 的 inotify 上限不夠時會提示；官方建議用 `files.watcherExclude` 排除大目錄，再調高系統上限                            |
| **Foam**                       | 兩者都有：每次啟動用 `findFiles` 列出所有筆記並讀內容，解析結果依內容的 checksum 存在磁碟快取                                                   | 借用 VS Code 的 `FileSystemWatcher`                                                                             | 解析後的資源（連結、區塊等），存在擴充套件的儲存區，分成 64 個 bucket 檔                                                                         | 用 VS Code 的檔案總管                                       | 有啟動時間的計時記錄，用來診斷慢的啟動                                                                                     |
| **Zettlr**                     | 兩者都有：每次啟動遞迴列出工作區所有路徑並 stat，mtime 沒變就用磁碟快取，變了才讀檔解析                                                         | chokidar 持續監看，可改用輪詢                                                                                   | 檔案描述（中繼資料與解析結果），存在使用者資料夾下分片的快取檔                                                                                   | 每個展開的目錄節點各自向主行程要下一層                      | 快取本身就是為大量檔案做的：作者寫約 6,000 個檔案時開機快 25% 到 90% 以上                                                  |

### Obsidian

Obsidian 不開源，以下只根據官方說明文件 [O1]、官方 changelog（在 obsidian-help repo 的 `Release notes/` 裡）、外掛 API 型別定義 `obsidian.d.ts` [O2] 與開發者文件 [O3]。

**1. 啟動時怎麼知道有哪些檔案：整棵掃一遍，再加上上次存下的快取。**

- 開發者文件明說：「As a part of Obsidian's vault initialization process, it will call `create` for every file.」所以外掛若只想知道新建的檔案，要把事件註冊放在 `onLayoutReady` 裡 [O3a]。`Vault.on('create')` 的型別註解也這樣寫 [O2c]。
- 載入完成後，整個筆記庫的檔案與目錄物件都在記憶體裡：`getAllLoadedFiles()`、`getMarkdownFiles()`、`getFiles()` 都是同步的，`getFileByPath()` 查路徑也是同步的 [O2b][O2d]。外掛指南要外掛用 `getFileByPath` 查路徑，不要把 `getFiles()` 整個走一遍，「especially for large vaults」[O3b]。
- 中繼資料快取（metadata cache）存在 IndexedDB，「preserves the Metadata cache when the application is closed」。開了 Apple 的 Lockdown Mode 時資料庫存不下來，所以「requiring reindexing each time the app starts」[O1a]。換句話說，正常情況下開機時會沿用上次的快取，不會整庫重新解析。
- 開機時怎麼判斷哪些檔案要重新解析，官方沒有公開。論壇上有人說是比對 mtime（社群說法，發文者自己也說「If I am not mistaken」）[O7]。

**2. 怎麼得知外部的變更：桌面版持續監看。**

- 說明文件：「Obsidian automatically refreshes your vault to keep up with any external changes.」[O1a]
- changelog 有監看相關的修正：0.5.0「Subfolder changes are now watched recursively on Linux」[O4a]；0.14.4 修了 Linux 上沒有監看設定目錄的問題 [O4b]。
- 符號連結的說明寫到，指向檔案的符號連結「Changes performed outside of Obsidian aren't watched for, so if you change the file directly, Obsidian won't detect the change, update search indexes, etc.」[O1c]，可見監看是以目錄為單位。
- 網路磁碟：論壇上 WhiteNoise 回覆「We don't support network drives … The file watcher doesn't work on network drives.」[O8]（頁面沒顯示身分，社群說法）。
- 用了哪個監看函式庫沒有官方說明。論壇上有人說是 Node 的 `fs.watch()`，在 Windows 上偶爾漏掉事件，只能重新載入 app（社群說法，至 2026-08 仍有人回報，沒有開發者回覆）[O9]。
- 行動版怎麼偵測外部變更沒有官方說明。行動版 1.2.1 修了「app freezing when resuming from another app when using a large vault」[O4c]，推測切回 app 時會做某種重掃。
- 快取和檔案對不上時，1.6.5 起可以在設定裡手動重建 [O4d][O1b]。

**3. 索引裡放什麼、存在哪裡、什麼時候重建。**

- 每篇筆記的 `CachedMetadata`：`links`、`embeds`、`tags`、`headings`、`footnotes`、`sections`、`listItems`、`frontmatter`、`frontmatterLinks` 等。不含全文 [O2a]。
- 全庫層級：`resolvedLinks`（來源路徑 → 目標路徑 → 次數）與 `unresolvedLinks` [O2a]。連結的解析用 `getFirstLinkpathDest(linkpath, sourcePath)` [O2a]。
- 檔案的 `TFile` 帶 `stat`（`ctime`、`mtime`、`size`）、`basename`、`extension` [O2e]。
- 事件：`changed`（一個檔案索引好了）、`resolve`、`resolved`（全部解析完，之後每次修改都會再觸發）。改名不會觸發 `changed`，要聽 `Vault.on('rename')` [O2a]。
- 存放位置：0.10.12 起「stores its cache/index in IndexedDB instead of as a JSON file, which caused typing lag previously for huge vaults」[O4e]。
- 重建：手動按「Rebuild vault cache」，「could take a few seconds to a few minutes depending on the size of your vault」[O1b]。1.6.0 起大於 2MB 的 Markdown 不索引 [O4f]。

**4. 目錄樹。** 資料層是整棵：檔案總管（File explorer）拿到的是記憶體裡完整的 `TFolder` 樹 [O2b]。畫面上是否只渲染可見的部分，官方沒有說明。changelog 只看得到 0.13.32「Fixed lag caused by file explorer in large vaults due to a Chromium bug」[O4g]，以及幾次修正「記住哪些目錄展開」的問題（1.2.4、1.5.1、1.6.2）[O4h]。

**5. 大型筆記庫。**

- 官方 changelog 多次處理：0.12.1 開庫時顯示索引進度 [O4i]、1.7 起檢視只在看得到時才載入 [O4j]、1.8.8 修了 Electron 33 起「large vaults to take significantly longer to load and save the cache」[O4k]、1.14 修了大型筆記庫裡 properties 在背景重算造成的輸入延遲 [O4l]。
- 社群回報：約 23k 篇的筆記庫每次開啟都重新索引；行動版關得太快，IndexedDB 還沒寫完，索引就沒了（社群說法）[O10][O11]。

### Logseq

Logseq 有兩代。這裡看的是「檔案圖譜（file graph）」那一代，處境和 Kushi 最像；原始碼固定在 0.10.9（`c67b8b5`）[L1]。網頁版用 File System Access 打開本機目錄的功能（程式裡叫 `nfs`，native file system）在 2025-05 的 commit「chore: remove nfs support」移除 [L2]。主線現在是 DB 版，資料存在 SQLite，網頁版放在 OPFS [L3][L4]。

**1. 啟動時怎麼知道有哪些檔案：先還原資料庫，再讀過所有檔案。**

- 整個圖譜的 Datascript 資料庫序列化後存起來：網頁版存在 IndexedDB，桌面版存在 `~/.logseq/graphs/<圖譜>.transit` [L5]。啟動時先 `db/restore!` [L6]。
- 圖譜就緒（`:graph/ready`）後，先讀首頁那一篇，再呼叫 `load-graph-files!`。它的說明寫著「This fn replaces the former initial fs watcher」：列出目錄裡所有檔案，找出資料庫有但磁碟上沒有的檔案刪掉，然後**對每個檔案 stat 加讀內容**，交給 `handle-changed!` 跟資料庫的內容比較。差異超過 100 個檔案時，會跳出「Loading changes from disk...」通知 [L7][L8]。
- 網頁版的列檔用 `getFiles`：遞迴走 `dirHandle.values()`，每個檔案呼叫 `getFile()` [L9]。所有檔案與目錄的 handle 都放在記憶體的 `nfs-file-handles-cache`，只有根目錄的 handle 存在 IndexedDB [L10]。
- 列檔時排除點開頭的路徑、`logseq/bak`，只收 `md`、`org`、`excalidraw`、`edn`、`css` [L10]。

**2. 怎麼得知外部的變更。**

- 桌面版：Electron 主行程用 chokidar 監看（`ignoreInitial true`、`awaitWriteFinish true`、`usePolling false`），刪除事件延遲 500ms 再確認檔案真的不在 [L11]。
- 網頁版：`watch-dir!` 是空的，什麼都不做 [L10]。使用者要從選單按「Refresh」（「Import changes from local files」），確認對話框寫著「Refresh detects and processes files modified on your disk that have diverged from the current Logseq page content」[L12][L13]。
- Refresh 的實作（`reload-dir!` → `compute-diffs`）：重新列出並**讀完所有檔案的內容**，用路徑集合算出新增與刪除，再逐檔比對內容找出修改 [L14]。
- 寫檔前先讀磁碟上的內容，跟資料庫裡的版本比對，不一致就不直接覆寫 [L10]。這跟 Kushi 的衝突處理是同一個想法。

**3. 索引裡放什麼、存在哪裡、什麼時候重建。** 整個圖譜解析成資料庫：檔案（路徑、內容、`last-modified-at`）、頁面、區塊、引用 [L15]。存在 IndexedDB 或 transit 檔。「Re-index」（「Rebuild the graph」）會丟掉資料庫，從檔案重建 [L13][L14]。

**4. 目錄樹。** Logseq 沒有目錄樹，介面上列的是頁面，頁面列表來自資料庫（依產品介面，沒有逐一對照原始碼）。

**5. 大型圖譜。**

- Logseq 主要開發者 tiensonqin 2024-04 在官方論壇說明為什麼做 DB 版，列出「Poor performance with large graphs」，以及在 Markdown 檔案上做即時協作的困難：「Creating a new block requires rewriting the entire Markdown file」[L16]。
- issue #1521：資產目錄裡有大量 PDF 時，Refresh 要好幾分鐘，甚至讓桌面版當掉；維護者修正後關閉 [L17]。

### SilverBullet

SilverBullet 是「伺服器存檔案、瀏覽器存完整副本」的架構，跟 Kushi 本機模式的處境不同，比較像 Kushi 未來的遠端模式。原始碼固定在 `5a13581`（2026-12-13）[S1]。

**1. 啟動時怎麼知道有哪些檔案。**

- 伺服器端：`fetch_file_list` 原本每次都用 `WalkDir` 走整個空間 [S2]。現在多了一層 `ListingCachedSpace`：檔案列表放在記憶體裡，由 watcher 的事件維持。watcher 描述不了的情況（溢位、目錄消失、事件跟不上）會丟掉快取，而且至少每 60 秒（`REVALIDATE_AFTER`）真的重走一次，抓 watcher 看不到的變更，例如網路檔案系統上別台機器的修改 [S3]。
- 用戶端（瀏覽器）：整個空間的檔案存一份在 IndexedDB [S4][S5]。同步引擎在 service worker 裡，每輪拿伺服器的完整列表，跟本機的快照（`SyncSnapshot`，記錄每個檔案的 `lastModified` 與 hash）比對 [S6]。

**2. 怎麼得知外部的變更：監看加輪詢。**

- 伺服器用 Rust 的 `notify`（OS watcher），事件經過去抖動與驗證後，用 SSE（`/.events`）推給用戶端；可以用 `SB_FS_WATCH=poll|off` 改成輪詢或關掉 [S7]。
- 用戶端把 SSE 當作「poll accelerator」：收到事件就同步那個檔案；連不上時每 60 秒試一次，輪詢是後備 [S8]。
- 輪詢間隔：整個空間每 20 秒同步一次，realtime 正常時放寬為 60 秒 [S9]。ADR 002 記的是「the whole space syncs roughly every 20 seconds, the currently open file every 4–5 seconds」[S10]。

**3. 索引裡放什麼、存在哪裡、什麼時候重建。**

- 物件索引（Object Index）：頁面、標題、任務、清單項目、標籤、關係（連結）等，每個都是有屬性的物件，可以查詢 [S11][S12]。
- ADR 003 的兩條原則：「Markdown is the source of truth … It is a cache, not the canonical store」；「The index lives in the client. It is built into IndexedDB in the browser … and maintained incrementally.」代價是「Every client (re)builds the index … large spaces take longer」[S11]。這和 Kushi 的 ADR 0001 立場一樣。
- 第一次在某個用戶端打開空間時從頭建，「can take seconds or minutes」，之後增量更新；`Space: Reindex` 整個重建 [S12]。

**4. 目錄樹。** Space Tree 的資料來自索引，用 `index.queryLuaObjects("page")` 一次取出所有頁面與文件；索引不可用時退回 `space.listPages()` [S13]。2.12.0 起只渲染畫面附近的列 [S14]。

**5. 大型空間。** 2.12.0 的 changelog：「Large spaces (tens of thousands of pages) are much faster: the first sync no longer slows down as it progresses, … the space tree only renders the rows near what's on screen, … The server also keeps the space's file list in memory, kept current by its file watcher, instead of re-scanning the whole folder for every client every few seconds, which mattered most on network drives, Docker volumes, and Windows.」[S14]

### VS Code

原始碼固定在 `95eb928`（2026-12-13）[V1]。

**1. 啟動時怎麼知道有哪些檔案：不事先知道。**

- 檔案總管（Explorer）不做全掃：目錄節點的 `fetchChildren` 在 `_isDirectoryResolved` 為 false 時才呼叫 `fileService.resolve` 列出這一層，只在依修改時間排序時才取 mtime（註解：「this can be expensive」）[V2]。
- 快速開啟（Quick Open）找檔案時，用 ripgrep `--files` 列出整個工作區 [V3]。結果只快取在這次選單裡：每次打開選單都建一個新的 `FileQueryCache` [V4]。VS Code 沒有跨工作階段的檔名索引。

**2. 怎麼得知外部的變更。**

- 桌面版：遞迴監看用 `@parcel/watcher`，非遞迴用 Node 的 `fs.watch`，放在獨立的 utility process；監看的路徑不見時，退回每 5 秒一次的 `fs.watchFile` 輪詢 [V5]。
- 網頁版（`HTMLFileSystemProvider`，File System Access）：瀏覽器有 `FileSystemObserver` 時，用它監看，把 `appeared`、`disappeared`、`modified` 轉成新增、刪除、更新事件；收到 `errored` 就停止監看。`moved` 和 `unknown` 沒有處理 [V6]。沒有 `FileSystemObserver` 時什麼都不做。
- 不論桌面或網頁：視窗取得焦點時重整檔案總管，「to compensate for missing file events #126817」[V7]。重整是把根節點的子項目全部忘掉（`forgetChildren`），再只重新解析展開中的目錄 [V8]。issue #126817 裡，維護者 isidorn 決定「refresh both when the window gets focus, and when the explorer becomes visible」，理由是「The tree refresh should be pretty fast」[V9]。
- 收到檔案事件後等 500ms 再反應，而且只有在父目錄已經解析過、卻不認識新檔案時才重整 [V10]。

**3. 索引。** 沒有持久的檔名或連結索引（見第 1 題）。網頁版的 `HTMLFileSystemProvider` 在記憶體裡記住拿過的檔案與目錄 handle [V6]。網頁版的 `stat` 對目錄回傳 `mtime: 0`，只有檔案有 `lastModified` [V6]。

**4. 目錄樹。** 展開時才載入，見第 1 題 [V2]。

**5. 大型工作區。** 官方 Linux 設定文件：出現「Visual Studio Code is unable to watch for file changes in this large workspace」（ENOSPC）時，表示 watcher 用完了 inotify handle；建議先把 `.venv` 這類大目錄加進 `files.watcherExclude`（預設已排除 `node_modules` 與部分 `.git` 目錄），再把 `fs.inotify.max_user_watches` 調到 524288 [V11]。

### Foam / Zettlr

**Foam**（VS Code 擴充套件，`4f0ff03`）[F1]

1. 每次啟動用 `workspace.findFiles` 列出所有筆記，用 `workspace.fs.readFile` 讀內容 [F2]。解析結果依「URI 加上檔案內容的 checksum」快取，所以內容沒變的檔案不必重新解析，但還是要讀 [F3]。
2. 用 VS Code 的 `createFileSystemWatcher`，加上 `onDidSaveTextDocument` [F4]。
3. 解析快取放在記憶體的 LRU，持久化成擴充套件儲存區裡 64 個 bucket 檔（`parser-cache/bucket-00.json` … `bucket-3f.json`），只重寫有變動的 bucket，所以「the cost of persisting is proportional to what changed, not to the workspace size」[F3]。
4. 沒有自己的目錄樹，用 VS Code 的檔案總管。
5. 程式裡有 `LoadProfiler`，把啟動時間拆成讀檔與解析，用來診斷使用者回報的慢啟動（issue #1689）[F4]。

**Zettlr**（Electron，`0d6f36f`）[Z1]

1. 每次開機在 splash screen 期間執行 `reindexFiles`，遞迴列出所有工作區的路徑 [Z2][Z3]。每個檔案先 stat，mtime 跟快取一樣就套用快取，不一樣才讀檔解析 [Z4]。
2. chokidar 持續監看（`ignoreInitial: true`），可以在設定裡改成輪詢 [Z5]。
3. 快取存在使用者資料夾的 `fsal/cache`，分成多個 shard 檔。檔頭說明寫著約 6,000 個檔案時產生約 100 個快取檔，開機時間快了「between 25 percent and over 90 percent」[Z6]。
4. 目錄樹的每個目錄節點掛上去時，各自向主行程要「下一層」（`read-directory`）；收合的目錄不渲染子節點；收到檔案事件時，只有直接父目錄的節點重新要一次子項目 [Z7]。
5. 見第 3 題。

### File System Access 的檔案監看

- **API**：`FileSystemObserver`。用 callback 建立，`observe(handle, { recursive })` 監看檔案或目錄，`disconnect()` 停止；紀錄的欄位有 `root`、`changedHandle`、`relativePathComponents`、`type`、`relativePathMovedFrom`；`type` 是 `appeared`、`disappeared`、`modified`、`moved`、`unknown`、`errored` [W1]。
- **狀態**：Chrome 129–134 做過 origin trial [W1]，Chrome 133 的 stable 版 release notes 列為正式功能 [W2]。MDN browser-compat-data 記為 Chrome 133 起支援、Chrome Android 不支援、Firefox 與 Safari 不支援，標 `experimental: true`、`standard_track: false` [W3]。規格還只是 whatwg/fs 裡的提案 [W4]。
- **限制**：
  - `unknown`：「This indicates that zero or more events were missed. Developers should poll the watched directory in response to this.」[W1]
  - 本機檔案系統的紀錄是 best-effort：「Linux has no native support for recursive watches」，遞迴監看時可能只收到「目錄被修改」這種粗略的紀錄，要自己列目錄找出哪裡變了 [W4]。
  - Windows 上跨目錄的 `moved` 會變成一個 `disappeared` 加一個 `appeared` [W1]。
  - 每個 origin 能監看的數量有上限，上限依作業系統而定、事先不知道；超過時收到 `errored`。權限被收回或監看的根目錄被刪掉也會收到 `errored` [W1]。
  - 頁面不在前景（例如進了 back/forward cache）時的變更，瀏覽器可以用一筆 `unknown` 表示「有東西變了」[W4]。
  - `unobserve()` 還沒實作，要用 `disconnect()` [W1]。
- **對 Kushi 的意義**（推測）：觀察者只在頁面開著的時候有效，關掉 Kushi 期間的變更不會有紀錄，所以重新開啟時仍然要比對一次；收到 `unknown` 或 `errored` 時也要退回重列。VS Code 網頁版是目前看到唯一實際用上它的對象，而且只處理新增、刪除、修改三種事件 [V6]。

## 量測

### 筆記庫的規模

量的是一個每天在用的筆記庫的複本，同一個筆記庫也在 Obsidian 裡打開，用同步工具同步。這裡只記數字，不記名稱與內容。

| 項目                                   | 數量                                                              |
| -------------------------------------- | ----------------------------------------------------------------- |
| 檔案（不含點開頭的項目）               | 6,181 個，共 491 MB                                               |
| 其中筆記（`.md`）                      | 4,323 篇，共 11 MB；中位數 1.5 KB，P95 9 KB，最大 92 KB           |
| 其中附件（圖片、PDF）                  | 約 1,050 個，共 450 MB                                            |
| 目錄（不含點開頭的項目）               | 514 個                                                            |
| 最深                                   | 9 層（從筆記庫根目錄算起，含檔案本身那一層）                      |
| 根目錄的項目                           | 9 個                                                              |
| 一個目錄裡的項目                       | 中位數 3 個，最多 1,216 個                                        |
| 點開頭的項目（`.obsidian` 與其他工具） | 3 個，底下共 64 個檔案、29 個目錄、18 MB；其中 `.obsidian` 2.2 MB |

### 方法

量測程式是 [`scripts/bench/vault-listing.ts`](../../scripts/bench/vault-listing.ts)，執行方式寫在檔頭。它只輸出數字，不輸出名稱。

- **環境**：Linux VM（Intel Core Ultra 9 285H，16 核），筆記庫放在 VM 的本機磁碟。Node 24.22，Playwright 內附的 Chromium（`chromium-1255`）。不是使用者平常用的 Windows 與 Chrome，那邊另外還有防毒與同步程式，數字可能更慢。
- **File System Access 用 OPFS 代替真實的目錄。** Playwright 會攔下 `showDirectoryPicker()`，自動化的瀏覽器沒辦法選真實磁碟上的目錄。所以先把筆記庫複製一份到 OPFS（origin private file system）：目錄與檔案都在，筆記的內容照抄，其他檔案只建空檔。API 跟 Kushi 用的 `FileSystemDirectoryHandle` 一樣，但底層不同：真實的目錄每一步都要經過瀏覽器的權限檢查和作業系統的檔案系統。**推測真實目錄只會比這裡慢，不會比較快**，所以這裡的數字應該當作下限。
- **走訪的程式**：照抄 `src/adapters/file-system-vault.ts` 的 `listFolder`，也就是一個目錄一個目錄依序 `await`。「同時走訪」則是把一個目錄底下的子目錄用 `Promise.all` 同時走。
- **冷與熱**：「冷」是在新開的程序（瀏覽器則是新開的瀏覽器）裡第一次做；「熱」是同一個程序裡馬上再做一次。作業系統的檔案快取沒有清掉，因為 VM 裡沒有權限，所以冷與熱幾乎一樣。
- 每項跑 5 次，取中位數。
- 讀筆記的時間不含列出筆記的時間。

### 結果

單位是毫秒，取 5 次的中位數，括號裡是冷的最快與最慢。

| 操作                                     | File System Access（OPFS），冷 | 熱     | Node `fs`，冷        | 熱    |
| ---------------------------------------- | ------------------------------ | ------ | -------------------- | ----- |
| 整棵，含點開頭（6,788 項）               | 1,072（1,051–1,089）           | 1,086  | 168（167–172）       | 142   |
| 整棵，不含點開頭（6,695 項），現在的做法 | 1,037（1,021–1,071）           | 1,037  | 161（158–164）       | 130   |
| 整棵，不含點開頭，同時走訪子目錄         | 348（345–351）                 | 351    | 38（32–46）          | 15    |
| 只列根目錄一層（9 項）                   | 2.7（2–4）                     | 1.6    | 1.6（1–2）           | 0.8   |
| 依序讀完 4,323 篇筆記                    | 12,502（11,386–12,661）        | 12,608 | 3,309（3,185–4,019） | 3,225 |
| 讀完 4,323 篇筆記，一次讀 16 篇          | 1,400（1,379–1,434）           | 1,406  | 344（339–358）       | 310   |

另外，把整個筆記庫複製進 OPFS 花了 74 秒，這跟 Kushi 沒有直接關係，只是說明 OPFS 的寫入也不快。

### 看出來的事

- **File System Access 比 Node `fs` 慢 4 到 9 倍。** 依序走完整棵是 6.4 倍，依序讀筆記是 3.8 倍，同時走訪的差距更大（9 倍）。走訪時每一個項目都要經過一次非同步呼叫，平均每個項目約 0.15 毫秒。
- **排除點開頭的項目幾乎沒有差別。** 這個筆記庫裡點開頭的項目很少（93 個），只差 3%。差別大的會是有 `.git` 的筆記庫，這裡沒有量到。
- **依序等每一步是主要的成本，不是項目的數量。** 同時走訪讓整棵快了 3 倍；同時讀 16 篇讓讀完全部筆記快了 9 倍。
- **只列一層幾乎不花時間。** 根目錄一層不到 3 毫秒。最大的那個目錄有 1,216 個項目，照每項 0.15 毫秒估計，列它要約 0.2 秒（估計，沒有單獨量）。
- **冷熱沒有差別。** File System Access 本身沒有快取，第二次一樣慢。只要每次都重新列，記住上次的結果不會讓這次變快。

## 對 Kushi 的建議

### M1 需要知道哪些檔案

先看 M1 本身需要什麼，再決定怎麼列：

- **目錄樹**：只需要展開的目錄。
- **`[[` 自動完成、點擊 `[[ ]]` 跳轉**：需要所有筆記的名稱，Obsidian 用「最短、不重複的名稱」解析連結，所以名稱是否重複也要知道。
- **改名或搬移時改寫連結（#20）**：需要找出哪些筆記連到被改名的筆記，也就是讀完所有筆記的內容。
- **`/id/` 網址（#19、ADR 0004）**：需要從筆記 ID 找到路徑，ID 寫在 frontmatter，也是要讀內容。

只有第一項能靠「只列看得到的部分」解決，其餘都需要整棵的名稱，有的還要讀內容。

### 建議

1. **M1 不做「只列看得到的部分」。** 它能省下的整棵走訪，`[[` 自動完成與連結解析還是要做。M1 改成展開時才列，只會多一條程式路徑，總成本不會變少。M2 上手機、遠端模式列一層要走網路時，再重新評估（見下一節）。
2. **M1 改成同時走訪子目錄（小改動，建議另開 issue）。** 在這個筆記庫上，整棵從約 1.0 秒降到 0.35 秒，Kushi 的模型和介面都不必改。回到 Kushi 時的重列本來就在背景，目錄樹不會空掉，只是外部的變更會晚一點出現；同時走訪讓這個延遲縮短到三分之一。
3. **M1 不做持久的索引。** 理由：
   - 檔名清單：每次開啟都要列一次整棵，有索引也一樣（Obsidian、Logseq、Zettlr、Foam 都是這樣），而 File System Access 的目錄沒有 mtime，沒辦法跳過沒變的子樹。所以索引省不了列檔，列完的結果放在記憶體就夠了。
   - 連結：#20 改名時，一次讀 16 篇把全部筆記讀一遍，約 1.4 秒（OPFS 下限）。改名是使用者主動做、不常做的操作，顯示進度就可以接受。真實目錄如果明顯慢很多，再考慮把連結記在記憶體，第一次讀過之後就不必重讀。
   - `/id/`：可以先用同樣的做法，在需要時讀一遍。等 #19 的討論決定 ID 的形式時再看。
4. **真正需要持久索引的是 M3 的反向連結與全文搜尋。** 那時再照這份研究設計：索引只是快取（ADR 0001），存在 `.kushi/` 或 IndexedDB；每個檔案用 `lastModified` 比對，沒變的就不重新解析，這是 Zettlr 的做法。不過 File System Access 要對每個檔案呼叫一次 `getFile()` 才拿得到 `lastModified`，這一步本身多慢，到時要另外量。開啟時列一次整棵，從快取先顯示，再在背景比對。
5. **`FileSystemObserver` 先不用。** 它只在桌面版的 Chromium 有（Chrome 133 起），只在 Kushi 開著時有效，還會用 `unknown` 和 `errored` 表示漏了事件，所以「回到 Kushi 時重列」怎樣都要保留。之後想讓外部變更更快出現時，可以照 VS Code 網頁版和 SilverBullet 的做法：有事件就先更新，但仍然在切回來時重列。

### 對 M2 遠端模式的影響

遠端模式透過轉接器（Adapter）讀寫網路上的筆記庫，每列一個目錄就是一次網路往返，成本跟本機完全不同。以下是推測，沒有量：

- 一個目錄一個目錄列的成本，主要會變成網路往返的次數。514 個目錄依序走，每次 50 毫秒就要 25 秒。遠端的轉接器最好能一次拿到整個筆記庫的檔案清單（例如服務端有遞迴列檔或變更清單的 API），而不是照本機的方式一層一層走。
- 遠端模式本來就有本機快取。那時「上次的檔案清單」本身就是快取的一部分，開啟時先用它顯示，再在背景跟服務端比對，跟 SilverBullet 的做法一樣。
- 所以 M1 不必為 M2 先做什麼。M1 的列檔維持在 `Vault.listTree` 這個介面後面，M2 的轉接器有它自己更適合的做法。

## 來源

Obsidian（不開源，只用官方文件、型別定義、changelog 與論壇公開發言）：

- [O1] Obsidian 說明文件原始檔，obsidianmd/obsidian-help `dfcde45`
  - [O1a] How Obsidian stores data — https://github.com/obsidianmd/obsidian-help/blob/dfcde45808a911f65e64de4337eb9d479a8d51bc/en/Files%20and%20folders/How%20Obsidian%20stores%20data.md （第 12、44–54 行）
  - [O1b] Settings › Rebuild vault cache — https://github.com/obsidianmd/obsidian-help/blob/dfcde45808a911f65e64de4337eb9d479a8d51bc/en/User%20interface/Settings.md#L262-L264
  - [O1c] Symbolic links and junctions — https://github.com/obsidianmd/obsidian-help/blob/dfcde45808a911f65e64de4337eb9d479a8d51bc/en/Files%20and%20folders/Symbolic%20links%20and%20junctions.md#L15
- [O2] `obsidian.d.ts`，obsidianmd/obsidian-api `3dd534d` — https://github.com/obsidianmd/obsidian-api/blob/3dd534d82a0bba0cc383657c95d83fa351646d72/obsidian.d.ts
  - [O2a] `CachedMetadata`（L2368 起）、`MetadataCache`（L6458–L6546）
  - [O2b] `Vault.getAllLoadedFiles` / `getMarkdownFiles` / `getFiles`（L10461–L10489）
  - [O2c] `Vault.on('create')`（L10490–L10498）
  - [O2d] `Vault.getFileByPath`（L10277）
  - [O2e] `TFile.stat` 與 `FileStats`（L9993 起、L4475–L4485）
- [O3] Obsidian 開發者文件原始檔，obsidianmd/obsidian-developer-docs `663ebfc`
  - [O3a] Optimize plugin load time — https://github.com/obsidianmd/obsidian-developer-docs/blob/663ebfc61060c22e85e0af12e681f63aa74b99bd/en/Plugins/Guides/Optimize%20plugin%20load%20time.md#L30-L32
  - [O3b] Plugin guidelines › Avoid iterating all files — https://github.com/obsidianmd/obsidian-developer-docs/blob/663ebfc61060c22e85e0af12e681f63aa74b99bd/en/Plugins/Releasing/Plugin%20guidelines.md#L227-L229
- [O4] 官方 changelog，obsidian-help `Release notes/` — https://github.com/obsidianmd/obsidian-help/tree/dfcde45808a911f65e64de4337eb9d479a8d51bc/Release%20notes
  - [O4a] v0.5.0 第 38 行；[O4b] v0.14.4 第 17 行；[O4c] Mobile/v1.2.1 第 10 行；[O4d] v1.6.5 第 11 行；[O4e] v0.10.12 第 18 行；[O4f] v1.6.0 第 64 行；[O4g] v0.13.32 第 6 行；[O4h] v1.2.4 第 12 行、v1.5.1 第 28 行、v1.6.2 第 27 行；[O4i] v0.12.1 第 5 行；[O4j] v1.7 第 16 行；[O4k] v1.8.8 第 20 行；[O4l] v1.14 第 38 行
- [O7] 論壇：Obsidian cache on startup（社群說法）— https://forum.obsidian.md/t/obsidian-cache-on-startup-notes-in-ram-for-quicker-loading/63198
- [O8] 論壇：File changes on a network drive made outside Obsidian are not shown（WhiteNoise 的回覆，頁面未顯示身分）— https://forum.obsidian.md/t/file-changes-on-a-network-drive-made-outside-obsidian-are-not-shown/22710
- [O9] 論壇：Windows: Sometimes changes made outside of Obsidian are not reflected in the Files pane（社群說法，無開發者回覆）— https://forum.obsidian.md/t/windows-sometimes-changes-made-outside-of-obsidian-are-not-reflected-in-the-files-pane/73451
- [O10] 論壇：Reindexes entire Vault every time on Obsidian startup（社群說法）— https://forum.obsidian.md/t/reindexes-entire-vault-every-time-on-obsidian-startup/95724
- [O11] 論壇：Unpractical vault load time for large vaults on mobile（社群說法）— https://forum.obsidian.md/t/unpractical-vault-load-time-for-large-vaults-on-mobile-indexeddb-transactions-are-not-flushed-to-disk/88470

Logseq：

- [L1] logseq/logseq 0.10.9（`c67b8b5`）— https://github.com/logseq/logseq/tree/c67b8b5fa47f8fe1e1954226c9bdfabd46ebb968
- [L2] commit「chore: remove nfs support」（2025-05-13）— https://github.com/logseq/logseq/commit/de88511bda4faef2b8c0b15e58581dad347e8eea
- [L3] README › Database Version（`18401fb`）— https://github.com/logseq/logseq/blob/18401fb02cf403067f3e00e7f314145d8e5c185f/README.md#L69-L73
- [L4] DB 版瀏覽器用 OPFS SAH pool 存 SQLite — https://github.com/logseq/logseq/blob/18401fb02cf403067f3e00e7f314145d8e5c185f/src/main/frontend/worker/platform/browser.cljs#L74-L81
- [L5] `db/persist.cljs`（IndexedDB 或 transit）— https://github.com/logseq/logseq/blob/c67b8b5fa47f8fe1e1954226c9bdfabd46ebb968/src/main/frontend/db/persist.cljs#L20-L37 ；transit 檔位置 — https://github.com/logseq/logseq/blob/c67b8b5fa47f8fe1e1954226c9bdfabd46ebb968/src/electron/electron/handler.cljs#L224-L289
- [L6] `restore-and-setup!` — https://github.com/logseq/logseq/blob/c67b8b5fa47f8fe1e1954226c9bdfabd46ebb968/src/main/frontend/handler.cljs#L79-L84
- [L7] `:graph/ready` — https://github.com/logseq/logseq/blob/c67b8b5fa47f8fe1e1954226c9bdfabd46ebb968/src/main/frontend/handler/events.cljs#L387-L400
- [L8] `load-graph-files!` — https://github.com/logseq/logseq/blob/c67b8b5fa47f8fe1e1954226c9bdfabd46ebb968/src/main/frontend/fs/watcher_handler.cljs#L192-L262
- [L9] `getFiles` — https://github.com/logseq/logseq/blob/c67b8b5fa47f8fe1e1954226c9bdfabd46ebb968/src/main/frontend/utils.js#L90-L120
- [L10] `frontend.fs.nfs` — https://github.com/logseq/logseq/blob/c67b8b5fa47f8fe1e1954226c9bdfabd46ebb968/src/main/frontend/fs/nfs.cljs （說明 L1–L7、讀檔 L131–L162、`readdir` L189–L202、`write-file!` L243–L260、`watch-dir!` L365–L369）
- [L11] Electron 的 chokidar watcher — https://github.com/logseq/logseq/blob/c67b8b5fa47f8fe1e1954226c9bdfabd46ebb968/src/electron/electron/fs_watcher.cljs#L61-L101
- [L12] 選單的 Refresh — https://github.com/logseq/logseq/blob/c67b8b5fa47f8fe1e1954226c9bdfabd46ebb968/src/main/frontend/components/repo.cljs#L154-L161 ；確認對話框 — https://github.com/logseq/logseq/blob/c67b8b5fa47f8fe1e1954226c9bdfabd46ebb968/src/main/frontend/handler/events.cljs#L635-L646
- [L13] 介面文字 — https://github.com/logseq/logseq/blob/c67b8b5fa47f8fe1e1954226c9bdfabd46ebb968/src/resources/dicts/en.edn#L384-L390
- [L14] `compute-diffs`、`reload-dir!`、`rebuild-index!`、`refresh!` — https://github.com/logseq/logseq/blob/c67b8b5fa47f8fe1e1954226c9bdfabd46ebb968/src/main/frontend/handler/web/nfs.cljs#L187-L310
- [L15] `->db-files`（存進資料庫的檔案欄位）— https://github.com/logseq/logseq/blob/c67b8b5fa47f8fe1e1954226c9bdfabd46ebb968/src/main/frontend/handler/web/nfs.cljs#L45-L80
- [L16] tienson，Why the database version and how it's going?（2024-04-29）— https://discuss.logseq.com/t/why-the-database-version-and-how-its-going/26744
- [L17] issue #1521 Refreshing a large graph (directory) — https://github.com/logseq/logseq/issues/1521

SilverBullet：

- [S1] silverbulletmd/silverbullet `5a13581` — https://github.com/silverbulletmd/silverbullet/tree/5a13581dbf48bcefbfe13fd48d42a9daa056321d
- [S2] `fetch_file_list` — https://github.com/silverbulletmd/silverbullet/blob/5a13581dbf48bcefbfe13fd48d42a9daa056321d/server-common/src/space/disk.rs#L355-L364
- [S3] `listing_cache.rs` — https://github.com/silverbulletmd/silverbullet/blob/5a13581dbf48bcefbfe13fd48d42a9daa056321d/server/src/listing_cache.rs#L1-L24
- [S4] Features/Sync — https://github.com/silverbulletmd/silverbullet/blob/5a13581dbf48bcefbfe13fd48d42a9daa056321d/docs/Features/Sync.md
- [S5] Architecture/Synced Files、Datastore — https://github.com/silverbulletmd/silverbullet/blob/5a13581dbf48bcefbfe13fd48d42a9daa056321d/docs/Reference/Internals/Architecture/Synced%20Files.md 、https://github.com/silverbulletmd/silverbullet/blob/5a13581dbf48bcefbfe13fd48d42a9daa056321d/docs/Reference/Internals/Architecture/Datastore.md
- [S6] `client/spaces/sync.ts` — https://github.com/silverbulletmd/silverbullet/blob/5a13581dbf48bcefbfe13fd48d42a9daa056321d/client/spaces/sync.ts
- [S7] `server/src/watcher.rs` — https://github.com/silverbulletmd/silverbullet/blob/5a13581dbf48bcefbfe13fd48d42a9daa056321d/server/src/watcher.rs#L1-L5 、L207–L222
- [S8] `client/realtime_events.ts` — https://github.com/silverbulletmd/silverbullet/blob/5a13581dbf48bcefbfe13fd48d42a9daa056321d/client/realtime_events.ts#L1-L11
- [S9] `client/service_worker/sync_engine.ts` — https://github.com/silverbulletmd/silverbullet/blob/5a13581dbf48bcefbfe13fd48d42a9daa056321d/client/service_worker/sync_engine.ts#L25-L26
- [S10] ADR 002 Sync Engine — https://github.com/silverbulletmd/silverbullet/blob/5a13581dbf48bcefbfe13fd48d42a9daa056321d/docs/Reference/Internals/ADR/002%20Sync%20Engine.md
- [S11] ADR 003 Indexed Object Graph — https://github.com/silverbulletmd/silverbullet/blob/5a13581dbf48bcefbfe13fd48d42a9daa056321d/docs/Reference/Internals/ADR/003%20Indexed%20Object%20Graph.md
- [S12] Concepts/Object Index — https://github.com/silverbulletmd/silverbullet/blob/5a13581dbf48bcefbfe13fd48d42a9daa056321d/docs/Reference/Concepts/Object%20Index.md#L13-L22
- [S13] `spaceContents` — https://github.com/silverbulletmd/silverbullet/blob/5a13581dbf48bcefbfe13fd48d42a9daa056321d/client/navigator/views/pages.ts#L104-L123
- [S14] CHANGELOG 2.12.0 — https://github.com/silverbulletmd/silverbullet/blob/5a13581dbf48bcefbfe13fd48d42a9daa056321d/docs/CHANGELOG.md#L164-L173

VS Code：

- [V1] microsoft/vscode `95eb928` — https://github.com/microsoft/vscode/tree/95eb928f220c6d1a7cec3ebb0d1a942f67ec1597
- [V2] `ExplorerItem.fetchChildren` — https://github.com/microsoft/vscode/blob/95eb928f220c6d1a7cec3ebb0d1a942f67ec1597/src/vs/workbench/contrib/files/common/explorerModel.ts#L342-L365
- [V3] ripgrep `--files` — https://github.com/microsoft/vscode/blob/95eb928f220c6d1a7cec3ebb0d1a942f67ec1597/src/vs/workbench/services/search/node/ripgrepFileSearch.ts#L32
- [V4] 快速開啟的快取 — https://github.com/microsoft/vscode/blob/95eb928f220c6d1a7cec3ebb0d1a942f67ec1597/src/vs/workbench/contrib/search/browser/anythingQuickAccess.ts#L218-L228
- [V5] VS Code wiki：File Watcher Internals — https://github.com/microsoft/vscode/wiki/File-Watcher-Internals
- [V6] `HTMLFileSystemProvider` — https://github.com/microsoft/vscode/blob/95eb928f220c6d1a7cec3ebb0d1a942f67ec1597/src/vs/platform/files/browser/htmlFileSystemProvider.ts （`stat` L62–L84、`readdir` L91–L108、監看 L288–L354）
- [V7] 取得焦點時重整 — https://github.com/microsoft/vscode/blob/95eb928f220c6d1a7cec3ebb0d1a942f67ec1597/src/vs/workbench/contrib/files/browser/explorerService.ts#L190-L199
- [V8] `ExplorerService.refresh` — https://github.com/microsoft/vscode/blob/95eb928f220c6d1a7cec3ebb0d1a942f67ec1597/src/vs/workbench/contrib/files/browser/explorerService.ts#L452-L460
- [V9] issue #126817 — https://github.com/microsoft/vscode/issues/126817
- [V10] 檔案事件的處理 — https://github.com/microsoft/vscode/blob/95eb928f220c6d1a7cec3ebb0d1a942f67ec1597/src/vs/workbench/contrib/files/browser/explorerService.ts#L50 、L117–L170
- [V11] VS Code on Linux › Common questions — https://code.visualstudio.com/docs/setup/linux#_common-questions

Foam / Zettlr：

- [F1] foambubble/foam `4f0ff03` — https://github.com/foambubble/foam/tree/4f0ff037b2365a48121d4bea1150c246318bd8a0
- [F2] `createMatcherAndDataStore` — https://github.com/foambubble/foam/blob/4f0ff037b2365a48121d4bea1150c246318bd8a0/packages/foam-vscode/src/vscode/services/editor.ts#L452-L531
- [F3] `VsCodeBasedParserCache` — https://github.com/foambubble/foam/blob/4f0ff037b2365a48121d4bea1150c246318bd8a0/packages/foam-vscode/src/vscode/services/cache.ts#L10-L35
- [F4] `extension.ts` — https://github.com/foambubble/foam/blob/4f0ff037b2365a48121d4bea1150c246318bd8a0/packages/foam-vscode/src/extension.ts#L93-L136
- [Z1] Zettlr/Zettlr `0d6f36f` — https://github.com/Zettlr/Zettlr/tree/0d6f36fccba5e75342b89dbde712177e6186fc91
- [Z2] 開機時 `reindexFiles` — https://github.com/Zettlr/Zettlr/blob/0d6f36fccba5e75342b89dbde712177e6186fc91/source/app/app-service-container.ts#L175-L181
- [Z3] `reindexFiles` 與 `readDirectoryRecursively` — https://github.com/Zettlr/Zettlr/blob/0d6f36fccba5e75342b89dbde712177e6186fc91/source/app/service-providers/fsal/index.ts#L285-L330 、L920–L935
- [Z4] mtime 相同才用快取 — https://github.com/Zettlr/Zettlr/blob/0d6f36fccba5e75342b89dbde712177e6186fc91/source/app/service-providers/fsal/fsal-file.ts#L105-L115
- [Z5] `FSALWatchdog` — https://github.com/Zettlr/Zettlr/blob/0d6f36fccba5e75342b89dbde712177e6186fc91/source/app/service-providers/fsal/fsal-watchdog.ts#L42-L75
- [Z6] `FSALCache` — https://github.com/Zettlr/Zettlr/blob/0d6f36fccba5e75342b89dbde712177e6186fc91/source/app/service-providers/fsal/fsal-cache.ts#L1-L20
- [Z7] 目錄樹節點 `TreeItem.vue` — https://github.com/Zettlr/Zettlr/blob/0d6f36fccba5e75342b89dbde712177e6186fc91/source/win-main/file-manager/TreeItem.vue#L120-L121 、L498–L539、L584–L586

File System Access 的檔案監看：

- [W1] Chrome for Developers：The File System Observer API origin trial — https://developer.chrome.com/blog/file-system-observer
- [W2] Chrome 133 release notes — https://developer.chrome.com/release-notes/133
- [W3] MDN browser-compat-data `api/FileSystemObserver.json` — https://github.com/mdn/browser-compat-data/blob/main/api/FileSystemObserver.json
- [W4] whatwg/fs 提案 FileSystemObserver（`db5f3ba`）— https://github.com/whatwg/fs/blob/db5f3bad6cece0986cea5ba8367facaabb81e587/proposals/FileSystemObserver.md
