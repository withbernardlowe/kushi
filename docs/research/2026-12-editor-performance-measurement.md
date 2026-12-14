# 研究：編輯器與前端專案怎麼自動量測效能、防止效能回歸

調查日期：2026-12-14。目的：Kushi 現在的效能測試 `src/editor/view/editor.performance.test.ts` 在 vitest 瀏覽器模式（browser mode，Playwright 驅動的 headless Chromium）裡，量每次輸入（打字、IME 組字結束、換行、貼上）造成的主執行緒工作毫秒數，取 30 次的 p95，要求小於 16 毫秒，而且放在 CI 的關卡裡。絕對毫秒門檻跟機器快慢有關，舊機器常常假失敗。改之前先看別的編輯器與前端專案怎麼量效能、怎麼防止效能回歸（performance regression），再對照目前初步決定的方向：

- CI 關卡改用不受機器影響的指標：(a) 用 `MutationObserver` 數每次輸入的 DOM 改動數，一萬字的筆記和短筆記要相等；(b) 同一台機器上，長筆記與短筆記的時間中位數比值小於 2。
- 「一個 frame 內完成」的絕對毫秒量測改成只報告、不擋 CI 的 benchmark，在參考機器上跑；什麼時候跑還沒決定。

來源規則：只用一手來源，也就是官方文件、原始碼（連結固定在調查當天的 commit）、規格、維護者本人的公開文章。來源若是賣相關服務的廠商，會標「廠商說法」。論壇上身分無法確認的人的說法標「社群說法」，我自己的推論標「推測」。來源編號見文末。有幾個網站（firefox-source-docs、chromium.googlesource.com、discuss.codemirror.net、sqlite.org、codspeed.io）擋了自動抓取，所以改讀它們在 GitHub 上的原始檔或鏡像，結果一樣固定在 commit。

## 結論摘要

- **大專案的 CI 關卡幾乎都不用「絕對毫秒 < 門檻」。** 做法分成三類：(1) 在專用、固定的硬體上連續量測 main 分支，用變動偵測（change detection）找出回歸點，再由人（sheriff）處理（Chromium、Firefox、rustc-perf）；(2) 同一台機器、同一個 job 裡跑基準版本（base）與新版本，看比值或信賴區間（Pinpoint、tachometer／Lit、VS Code 的 chat perf、asv）；(3) 改量不受機器影響的計數（rustc-perf 與 SQLite 量指令數、React 量 bundle 大小、CodeMirror 用 DOM 節點有沒有被重用來測重繪範圍）。前兩類拿到的都是「跟誰比」的相對結果，沒有一個是「這台機器上要小於 16 毫秒」。
- **編輯器專案本身幾乎沒有在 CI 跑時間型 benchmark。** CodeMirror 6 與 Monaco 的 repo 裡沒有 benchmark；ProseMirror 只有一個 2016 年的手動頁面；Lexical 的 benchmark 明寫「不在 CI 跑」，只檢查型別。CodeMirror 防回歸的方式是單元測試直接斷言「沒改到的行，DOM 節點還是同一個」，這是計數型或結構型指標，跟 Kushi 的方向 (a) 同一路。
- **方向 (a) 是對的，但只數 DOM 改動會漏掉兩種常見的回歸。** 一是跟 DOM 無關、與筆記長度成正比的工作（每次按鍵重新解析整篇、重算所有行的裝飾、把整篇轉成字串），DOM 改動數完全一樣，時間卻變成 O(n)；二是一次改動就讓整份文件重算樣式或重新排版（例如改了根元素的 class，或用了影響整棵樹的選擇器），`MutationObserver` 只會記到一筆。前者要靠方向 (b) 抓，後者可以從 trace 的 `UpdateLayoutTree.elementCount` 與 `Layout.dirtyObjects` 數出來，這兩個也是計數。
- **方向 (b) 可行，但要照業界的做法降低雜訊。** 在 GitHub Actions 上，同一個 job 裡比兩個相同的版本，交錯跑（A→B→A→B）時比值的標準差約 0.05，最極端的落在 0.51～1.36；不交錯時誤報變成兩倍多。所以長短筆記要交錯量；長筆記最好比短筆記長 10 倍以上，讓 O(1) 的比值約 1、O(n) 的比值約 10，門檻 2 離兩邊都遠；短筆記的單次時間可能接近 `performance.now()` 的 0.1 毫秒解析度，要把多次輸入加總後再比。
- **CPU 節流（CPU throttling）不能把不同機器拉成一樣。** Chromium 的 `Emulation.setCPUThrottlingRate` 是「相對主機的倍數」：在渲染主執行緒上每跑一段，就空轉 (倍數−1) 倍的時間。快機器的 4 倍和慢機器的 4 倍還是差一樣多。Lighthouse 與 DevTools 為此另外跑一個小 benchmark 來「校正」倍數，但那只是粗略近似，適合拿來在快機器上重現慢機器的感覺，不適合當 CI 的正規化。
- **絕對毫秒的 benchmark 建議手動在參考機器上跑，不要每個 PR 都在 GitHub 的共用 runner 上跑。** 共用 runner 量到的絕對值不代表參考機器，拿它當報告只會製造雜訊。改動 `src/editor/` 的熱路徑時，以及發版前，在參考機器上跑一次、把結果貼進 PR 就夠了。等哪天有固定的自架機器，再考慮 nightly。
- **除錯靠 trace，不靠 CI 數字。** CI 只負責說「變慢了」，找原因要錄 trace：DevTools Performance 面板、在編輯器裡加 `performance.mark/measure`（會出現在 trace 的自訂軌道上），或在測試裡透過 vitest 的 `cdp()` 呼叫 CDP 的 `Tracing.start`。Event Timing 的精度是 8 毫秒、Long Animation Frames 只回報 50 毫秒以上的 frame，都太粗，不適合拿來量 16 毫秒以內的預算。

## 各專案的做法

### 比較表

| 專案                     | 量什麼                                                                                                       | 怎麼處理機器差異與雜訊                                                                            | 多久跑、在哪跑                                                                               | 怎麼回報                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| **CodeMirror 6**         | 沒有時間型 benchmark；單元測試斷言重繪範圍（沒改的行與 mark 節點被重用、只畫可見範圍）                       | 用結構斷言，不量時間，所以沒有機器差異                                                            | 單元測試，每次測試都跑                                                                       | 測試失敗                                                          |
| **ProseMirror**          | 一個手動的 benchmark 頁面：打出一整篇文件、在文件裡反覆改動，印出毫秒數                                      | 沒有處理                                                                                          | 手動；2016 年之後沒更新                                                                      | `console.log`                                                     |
| **VS Code / Monaco**     | 啟動時間（`vscode-perf`）；Chat 面板的時間、layout 次數、樣式重算次數、long task 數、記憶體                  | 同一個 job 裡先跑基準版本再跑新版本，中位數變化超過門檻（預設 20%）且 Welch t 檢定顯著才算回歸    | Chat perf 是手動觸發的 GitHub Actions（`workflow_dispatch`），跑在 GitHub 的 `ubuntu-latest` | Actions 的摘要與 artifact；Monaco 的 repo 沒有 benchmark          |
| **Lexical**              | Vitest bench（Node 與 jsdom）；選擇性開啟的效能測試，斷言「有擴充／沒擴充」的時間比                          | 文件明寫數字跟機器有關、只能同機比較；交錯跑兩邊、輪換版本順序、取中位數                          | 不在 CI 跑，CI 只檢查 benchmark 的型別                                                       | 本機輸出表格                                                      |
| **Chromium**             | Blink perf tests（每秒次數、時間，或 trace 裡特定事件的 CPU 時間）、Speedometer 等；用 crossbench 跨瀏覽器跑 | 專用的實體機器（數十種硬體）；變動偵測；Pinpoint 每一輪都在同一台裝置上跑兩邊                     | main 上連續跑（測試太久，一次涵蓋一段 commit 範圍）；送出前可用 Pinpoint 手動跑 try          | 效能儀表板的警報 → sheriff 開 bug → Pinpoint 二分找出 commit      |
| **Firefox**              | Talos、Browsertime（raptor）、AWSY（記憶體）、建置大小等                                                     | 固定的 CI 硬體；警報門檻 2%（AWSY 0.25%）；t 檢定式的變動偵測，往後要 12 個資料點；可重跑增加樣本 | 每次 push 或每幾個 revision 跑一次；patch 可以推到 try，用 PerfCompare 比                    | Perfherder 警報 → sheriff 開 bug 並 needinfo 作者，必要時 backout |
| **React**                | 手動 benchmark（本機 vs merge base）；CI 量 bundle 大小                                                      | benchmark 在同一台機器上跑兩邊；bundle 大小是確定的數字                                           | bundle 大小每個 PR 都跑；benchmark 手動                                                      | sizebot 在 PR 上留言                                              |
| **Lit（用 tachometer）** | 瀏覽器裡的 `performance.measure`（render、update）                                                           | 同一個 job、同一個瀏覽器裡交錯跑這個 PR 與 main，報 95% 信賴區間                                  | 每個 PR，GitHub 的 `ubuntu-latest`                                                           | PR 留言；沒看到依結果讓 PR 失敗的設定（推測只報告）               |
| **rustc-perf**           | 預設是指令數（`instructions:u`），也有 cycles、wall time、記憶體                                             | 專用機器；指令數變異最小；顯著與否用歷史資料的四分位距（IQR）判斷                                 | 每個 merge 都跑；PR 可手動要求 try 跑                                                        | perf.rust-lang.org 的比較頁、每週 triage                          |
| **SQLite**               | cachegrind 量 `speedtest1` 的指令數                                                                          | 指令數，跟機器負載無關                                                                            | 手動，在進 trunk 之前                                                                        | 兩份文字報告做 diff                                               |

### CodeMirror 6

`@codemirror/view` 與 `codemirror/dev` 的 repo 裡沒有 benchmark 或效能相關的檔案 [C1][C6]。它怎麼防止重繪範圍變大，從測試看得出來：

- 「redraws lazily」：在第二行插入一個字，斷言第一行與第三行的 DOM 節點和文字節點還是同一個物件 [C2]。
- 「only draws visible content」：500 行的文件捲到中間，斷言 `contentDOM` 的子節點少於 500 個，而且插入換行後，代表不可見範圍的 gap 節點被重用 [C3]。
- 「reuses line nodes」「reuses mark nodes」：改動之後，原本的行節點與 mark 節點仍在 DOM 裡 [C4][C5]。

這些測試不量時間，量的是「動了哪些節點」，跟機器快慢無關，每次跑單元測試都會跑。Speedometer 3 有一個 `Editor-CodeMirror` 工作負載 [B8]，所以 CodeMirror 的時間效能其實是在瀏覽器廠商那邊被量的，不是在 CodeMirror 自己的 CI。

### ProseMirror

`prosemirror` 主 repo 的 `demo/bench/` 有一個手動頁面：按鈕「Type out a document」會一個字一個字打出一篇範例文件（可選擇只用 transform、加上 state、加上 history、加上 view），「Mutate inside a document」在小或深的文件裡改十萬次，最後用 `console.log` 印出毫秒數，也可以勾選「profile」開 `console.profile` [P1]。這個目錄最後一次修改是 2016-12-02，裡面還在用早已移除的 `applyAction` API [P1][P2]，可見沒有持續維護，也沒有接上 CI。

### VS Code / Monaco

Monaco（`microsoft/monaco-editor`）的 repo 裡沒有 benchmark [V7]。VS Code 本身有幾種：

- **啟動效能**：`scripts/code-perf.js` 包裝 `@vscode/vscode-perf`，對指定的 build（本機、insider、stable）量啟動時間 [V6]。
- **Chat 面板的效能比較**（最接近 Kushi 的情境，都是量一次互動造成的渲染工作）：GitHub Actions 的 `chat-perf.yml` 只能手動觸發（`workflow_dispatch`），跑在 GitHub 的 `ubuntu-latest` 上 [V1]。腳本用 Playwright 開 Electron，對每個情境跑 5 次（可調），量 time-to-first-token、完成時間、layout 時間，以及從 CDP `Performance.getMetrics` 前後相減得到的 `LayoutCount`、`RecalcStyleCount`，還有從 trace 數出的 long task 數 [V2]。
- **判定方式**：每個指標算基準版本與新版本的中位數變化，超過門檻（預設 20%，可以按指標設定，例如 time-to-first-token 用絕對值 100ms）**而且** Welch t 檢定顯著，才判為 `REGRESSION`；超過門檻但不顯著的標成 `noise` [V3][V4]。基準版本預設是一個已發布的版本，跟新版本在同一個 job、同一台 runner 上依序跑 [V5]。

VS Code 的做法說明了兩件事：(1) 即使是微軟，在 GitHub 的共用 runner 上也只做「同機、基準 vs 新版本」的相對比較，而且是手動觸發；(2) 他們把 layout 與樣式重算的「次數」當成跟時間並列的指標。

### Lexical

Lexical 有兩種東西：

- `packages/lexical/src/__bench__/`：用 Vitest 的 `bench` 量資料結構與 jsdom 裡的編輯器操作。README 寫明「數字跟機器有關，只能在同一台機器、同樣負載下比較，不要跨硬體比較」「benchmark 的時間不在 CI 跑，CI 只檢查 benchmark 的型別」[L1]。比較不同 revision 的腳本會「輪換 revision 的順序跑九輪、報中位數」，以減少分次執行之間的漂移 [L1]。
- `BlockIdExtension.perf.test.ts`：在一萬個區塊的文件上，比較「有擴充」與「沒擴充」兩個編輯器做同樣操作的時間中位數，兩邊交錯跑、每輪交換先後順序，斷言像 `with < without × 1.05 + 0.5ms` 這樣的「比值加上一點絕對寬限」。這個測試要設 `BLOCK_ID_PERF=1` 才會跑，註解寫明理由是「時間跟機器有關」[L2]。

另外 playground 有一個 `TypingPerfPlugin`，在真實瀏覽器裡記錄每次輸入到下一個 `setTimeout` 的時間，給人手動看 [L3]。

Lexical 的效能測試跟 Kushi 的方向 (b) 很像：同一個程序裡比兩個情境的比值，並且多給一個絕對寬限（`+ 0.5`），避免很小的數字互除時被雜訊放大。差別是 Lexical 選擇不把它放進 CI。

### Chromium：Blink perf tests、Speedometer、crossbench、Pinpoint

- **實驗室**：chrome.perf 實驗室持續測試 Chromium 的 commit，由 perf sheriff 輪值監看 [B1]。每個平台的 tester 一次涵蓋「上次測到的 commit 到最新建好的 commit」整段範圍 [B2]；測試太久，不能每個 revision 都跑，所以回歸要再由 Pinpoint 在範圍裡二分找出是哪個 CL [B3]。硬體是一份固定清單：各版本的 Pixel 與 Android Go、Mac mini、MacBook Pro、Windows 桌機與低階 HP 筆電、Linux 工作站等 [B5]。
- **變動偵測**：效能儀表板的變動偵測是簡化的 step detection，2019 年起加上 Mann–Whitney U 檢定與 Kolmogorov–Smirnov 檢定做逐次二分；參數包括前後區段的最小長度、最小絕對變化、最小相對變化、「像不像一個台階」、標準差的倍數 [B6]。
- **送出前的 try**：Pinpoint 可以對一個還沒合併的 patch 跑「有 patch」與「沒 patch」兩邊；文件列的理由是「裝置與 CI 完全相同」「開了 maintenance mutex 減少背景程序的雜訊」「自動重複多次」「每一輪都在同一台裝置上跑兩邊，排除裝置之間的差異」[B4]。
- **Blink perf tests**：對 Blink 暴露給網頁的介面做微 benchmark，一個 HTML 檔用 `PerfTestRunner.measureTime` 或 `measureRunsPerSecond`；也可以指定 `tracingCategories` 與 `traceEventsToMeasure`，改報 trace 裡這些事件每輪的 CPU 時間 [B7]。
- **Speedometer 3**：用模擬的使用者操作量網頁應用的回應速度，包含 CodeMirror 與 TipTap 兩個編輯器工作負載。為了讓時間夠長、超過計時精度，會同步做大量操作（例如加一百個待辦事項）；同步部分結束後，用一個緊接著排程的計時器估計非同步的工作（layout、paint 等）[B8]。新版預設改用 `requestAnimationFrame` 觸發同步部分並量非同步時間（`measurementMethod = "raf"`），舊的 `setTimeout` 方式仍可選 [B9]。
- **crossbench**：Chromium 的跨瀏覽器、跨平台 benchmark 執行器，用「探針（probe）」從瀏覽器或系統取數字，範圍從一小段 JavaScript 到整個系統的 profiling [B10]。

### Firefox：Talos、Perfherder

- **門檻**：任何測試超過它所屬框架的門檻就會產生警報；AWSY（記憶體）是 0.25%，Talos、Browsertime 與建置指標是 2%，個別測試可以調整，例如 Dromaeo 是 5%；太吵的測試會被整個移除 [M1]。文件說 2～3% 是他們「偵測的極限」，這個範圍的變化常要 sheriff 重跑確認 [M2]。
- **頻率**：依測試而定，每個 revision 都跑或每幾個 revision 跑一次；大多數是後者（coalescing），所以常要回填（backfill）中間的 revision 才能確定是誰 [M1]。
- **變動偵測**：Perfherder（Treeherder 的一部分）的 t 檢定路徑用 `detect_changes`，比較前後視窗，前面至少 12 點、最多 24 點，後面 12 點；變化百分比小於門檻的不發警報 [M3]。文件解釋「需要往後 12 個資料點」是因為資料越多越有把握，代價是 Beta 分支要 10 天才湊得到 [M1]。新版的程式還有一條 `mozdetect` 路徑，跑多種變點偵測方法再投票 [M3]。
- **處理**：sheriff 開 bug、needinfo 作者，回歸可能被 backout [M1]。開發者送出前，建議推到 try 再用 PerfCompare 跟基準 revision 比，理由是「CI 的硬體跟本機特性不同，本機不一定量得出同樣的差異」[M2]。多數 Browsertime 測試在跑完時會順便產生一份 Firefox Profiler 的 profile，也可以加 `--gecko-profile` 重跑 [M2]。

### React、Lit 與 tachometer

- **React**：`scripts/bench/` 是手動的 benchmark，預設「本機的 repo」對「遠端的 merge base」，兩邊在同一台機器上建置、跑同一組 benchmark [R1]。CI 每個 PR 量的是 bundle 大小，由 sizebot 在 PR 上留言 [R2]。bundle 大小是確定的數字，是典型的計數型指標。
- **Lit**：每個 PR 都在 `ubuntu-latest` 上跑 tachometer，設定裡同一個 benchmark 展開成「this-change」與「tip-of-tree」（從 main 抓下來建置）兩個版本，量頁面裡的 `performance.measure`（render、update、nop-update），結果用 `tachometer-reporter-action` 留言到 PR [R3][R4]。
- **tachometer**：在瀏覽器裡跑 benchmark，兩個版本輪流（round-robin）跑，報「變化百分比的 95% 信賴區間」；可以自動加樣本，直到差異在統計上分得出來或超時 [R5]。這個 repo 已經封存（archived）[R5]。

### rustc-perf、SQLite、CodSpeed：計數型指標

- **rustc-perf**：收集器是 Hetzner 上的專用機器 [N2]。可以量指令數、cycles、wall time、最大記憶體等；「指令數是預設，因為它的變異最小」，已知指令數變異大的 benchmark 會在比較頁上標「?」[N1]。每個 bors 合併都跑，PR 可以用 `@bors try @rust-timer queue` 要求跑一次，幾小時後出結果 [N1]。一個結果算不算顯著，是看它的變化是否超過歷史資料的上圍籬（文件的公式寫 `Q3 + 3 × IQR`，同一段文字卻寫 1.5 倍）[N3]。
- **SQLite**：比較兩版 amalgamation 的程序是用 `valgrind --tool=cachegrind` 跑 `speedtest1`，再用 `cg_annotate` 輸出指令數 [N5]。文件說「效能與大小的檢查應該在進 trunk 之前做」，是手動流程，結果是兩份文字報告的 diff [N4]。
- **CodSpeed**：在 CI 用 CPU 模擬（valgrind 為基礎）量測，宣稱變異小於 1%（廠商說法）；也警告在一般 VM 或 GitHub 的共用 runner 上用 walltime 模式「會得到不一致的資料」[N6]。值得注意的是它的 Node.js 整合：為了讓指令數穩定，模擬模式會關掉 V8 的最佳化編譯器（`--no-opt`、Node 24 起還加 `--no-maglev`），並開 `--predictable` 等旗標；註解提到 Maglev 會讓熱函式的指令數少約 4 倍 [N7]。也就是說，JavaScript 的指令數要穩定，就得量一個跟實際執行不同的程式（沒有 JIT 最佳化）。

## 不受機器快慢影響的方法

### 各方法比較

| 方法                                       | 例子                                                                                             | 優點                                                                       | 缺點                                                                                                                                    |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| DOM 改動數、節點是否被重用                 | CodeMirror 的重用測試 [C2]–[C5]；Kushi 的方向 (a)                                                | 確定、零雜訊；失敗時直接指出「多動了哪些節點」；任何機器、任何瀏覽器都能跑 | 看不到跟 DOM 無關的工作；看不到一次改動引發的大範圍樣式重算或排版                                                                       |
| 樣式重算與排版的次數                       | CDP `Performance.getMetrics` 的 `LayoutCount`、`RecalcStyleCount` [W5]；VS Code chat perf [V2]   | 確定；能抓到強制同步排版（forced reflow）次數變多                          | 只數次數不數範圍：一次重算整份文件與一次重算一個元素都算 1；只有 Chromium                                                               |
| 樣式重算與排版的範圍                       | trace 事件 `UpdateLayoutTree` 的 `elementCount`、`Layout` 的 `dirtyObjects`／`totalObjects` [W6] | 確定，而且直接反映「工作跟文件大小有沒有關」                               | 要錄 trace（CDP `Tracing`）、解析 JSON；欄位是 Chromium 內部格式，可能改版                                                              |
| 指令數                                     | rustc-perf [N1]、SQLite [N5]、CodSpeed [N6]                                                      | 變異極小（rustc-perf 選它當預設的理由）                                    | 在瀏覽器裡做不到（要 valgrind 包住整個瀏覽器）；JavaScript 要關掉 JIT 最佳化才穩定 [N7]，量到的不是實際執行；看不到快取與分支預測的差異 |
| 規模比值（同一次執行裡，大輸入 ÷ 小輸入）  | Lexical 的有／沒擴充比值 [L2]；Kushi 的方向 (b)                                                  | 機器快慢大致抵銷；直接檢查「複雜度」這個真正在乎的性質                     | 兩個數都小時，比值被計時解析度與雜訊放大；固定成本大時會掩蓋成長；仍是時間，仍有雜訊                                                    |
| 同機 A/B（同一個 job 跑 base 與 PR）       | Pinpoint [B4]、tachometer／Lit [R3][R5]、asv [G1]、VS Code [V3]、React [R1]                      | 抓得到任何種類的變慢，不必事先猜是哪一種                                   | 要建置兩次、跑兩倍久；共用 runner 上仍有誤報（見下一節的資料）；只說「比 base 慢多少」，不說「是否在 16 毫秒內」                        |
| CPU 節流                                   | `Emulation.setCPUThrottlingRate` [W1]                                                            | 在快機器上把問題放大到看得見                                               | 倍數相對主機，不會把不同機器拉成一樣（見下）                                                                                            |
| 校正（先跑小 benchmark，再換算倍數或門檻） | Lighthouse 的 `benchmarkIndex` [W4]、DevTools 的節流校正 [W3]                                    | 讓「模擬低階裝置」在不同主機上大致一致                                     | 小 benchmark 只是 CPU 能力的粗略代表，跟編輯器的工作（DOM、排版）不成線性；校正本身也有雜訊                                             |

### CPU 節流的實際語意

- CDP 規格只說：「啟用 CPU 節流以模擬慢的 CPU」，`rate` 是「減速倍數（1 是不節流，2 是慢 2 倍）」[W1]。
- 實作在 Blink 的 `ThreadCPUThrottler`：另開一條執行緒，每 200 微秒對被節流的執行緒送一次 `SIGUSR2`（Linux／macOS）；被節流的執行緒在 signal handler 裡**忙等** `上次執行的時間 × (倍數 − 1)`（上次執行時間最多算 1 毫秒）。Windows 則是暫停該執行緒再恢復 [W2]。
- 所以它是「主執行緒每跑一段，就多耗掉 (倍數−1) 倍的時間」：實際的 CPU 速度沒變，只是把渲染主執行緒的 wall time 拉長。合成器、GPU、光柵化（raster）等其他執行緒不受影響（推測，從實作只節流單一執行緒推得）。
- 這也解釋了為什麼它不能正規化不同機器：快機器上一段 1 毫秒的工作變 4 毫秒，慢機器上同一段 3 毫秒的工作變 12 毫秒，兩台的比例跟沒節流時一樣。Lighthouse 的文件直接說：「CPU 節流是相對主機效能來表示的……比較不同報告之前要先校正你的裝置」，預設的 4 倍是讓「典型的高階桌機」落到「中階手機」的區間，較弱的機器應該調低 [W4]。
- DevTools 的校正功能就是這個想法的自動化：跑 Lighthouse 的 BenchmarkIndex（每次 250 毫秒），用二分法找出讓分數接近「中階裝置（Pixel 5，1000 分）」與「低階裝置（Moto G4 Power 2022，264 分）」的節流倍數；註解自己承認「結果跟時脈不是線性關係」[W3]。

**對 Kushi 的意義**：CPU 節流適合在開發機上重現「慢機器上打字卡頓」，不能拿來讓 CI 的絕對門檻在每台機器上都公平。

## 什麼時候跑

### 各專案的選擇

| 時機                   | 誰這樣做                                                                                                                      | 適合                                        |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| 每個 PR，擋合併        | CodeMirror 的結構測試 [C2]；React 的 bundle 大小（留言，不擋）[R2]                                                            | 確定的指標（計數、結構、大小）              |
| 每個 PR，只報告        | Lit 的 tachometer [R3]                                                                                                        | 同機 A/B 的相對變化，有共用 runner 的雜訊   |
| merge 到 main 後連續跑 | Chromium [B1][B2]、Firefox [M1]、rustc-perf [N1]                                                                              | 有專用硬體與專人（sheriff）處理警報的大專案 |
| 手動，送出前           | Pinpoint try [B4]、Firefox try + PerfCompare [M2]、rustc-perf try [N1]、SQLite [N4]、VS Code chat perf [V1]、React bench [R1] | 動到熱路徑的改動；每次都跑太貴的 benchmark  |
| 不在 CI 跑             | Lexical [L1]、ProseMirror [P1]                                                                                                | 只在開發效能改動時手動比較                  |

沒有看到哪個專案在共用 runner 上每個 PR 以絕對時間擋合併。

### GitHub Actions 共用 runner 的雜訊：一手資料

能找到的一手量測不多：

- **Quansight Labs（2021，Jaime Rodríguez-Guerra）**：為 scikit-image 做的實驗。在 GitHub Actions 上，每 6 小時一次、連續 16 天，在**同一個 job** 裡用 asv 比較兩個程式碼相同的 commit（75 個 benchmark），理想比值是 1.0 [G1]。
  - 預設（兩輪、交錯 A→B→A→B）：比值最小 0.51、最大 1.36，平均 1.00、標準差 0.05；以 asv 預設的 1.2 倍門檻，108 次執行裡有 4 次誤報（3.7%）。
  - 不交錯：最大到 1.50，誤報 6/66（約 10%）。
  - 只跑一輪：最大到 2.76，誤報 8/64（12.5%）。
  - 作者的結論：同一個 job 裡做相對比較「足以偵測 50% 以上的回歸」，有些專案用 2.0 的門檻也可以接受 [G1]。
- **CodSpeed**：README 警告在共用 runner 上用 walltime 模式會得到不一致的資料 [N6]。它的部落格另有共用 runner 變異的數字，但網站擋了自動抓取，沒能讀到原文，這裡不引用。
- **Firefox** 在自家的 CI 硬體上，偵測極限也只有 2～3% [M2]，可以當作「專用硬體能做到多細」的參考。

這份 Quansight 的資料是 Python 的 CPU 密集 benchmark，跟 Kushi 在 headless Chromium 裡量單次輸入不完全一樣，但「交錯跑」與「同一個 job」的效果應該可以類推（推測）。

## 怎麼針對效能問題除錯

| 工具                                       | 用途                                                                                                                                                         | 限制                                                                                           |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Chrome DevTools Performance 面板           | 手動錄一段打字，看主執行緒火焰圖、Recalculate Style 與 Layout 的範圍、強制排版的呼叫堆疊                                                                     | 手動；結果因機器而異                                                                           |
| `performance.mark` / `performance.measure` | 在編輯器的關鍵步驟（解析、渲染、選取同步）打點；會在 trace 裡變成自訂軌道，chrome-devtools-mcp 也能分析這種軌道 [W14]；tachometer 與 Lit 也是量這個 [R3][R5] | 只量你打點的範圍                                                                               |
| CDP `Tracing.start` / `Tracing.end`        | 程式化錄 trace，可指定類別、用串流回傳 [W11]；在 vitest 瀏覽器模式裡可以透過 `cdp()` 送 [W13]                                                                | 只有 Chromium；trace 檔大，要另外解析                                                          |
| Playwright `browser.startTracing`          | 錄一份能用 DevTools Performance 面板打開的 trace，可附截圖 [W12]                                                                                             | 只有 Chromium；是 Node 端的 API，vitest 的測試程式碼裡拿不到 `browser`，要改用 `cdp()`（推測） |
| 自動分析 trace                             | Perfetto 的 trace processor 能讀 Chrome 的 JSON trace，用 SQL 查詢 [W15]；chrome-devtools-mcp 用 DevTools 的 trace 模型產生 Insights，並能分析自訂軌道 [W14] | 欄位是 Chromium 內部格式                                                                       |
| CDP `Performance.getMetrics`               | 前後相減得到這段期間的 `LayoutCount`、`RecalcStyleCount`、`LayoutDuration`、`ScriptDuration` 等 [W5]                                                         | 只有總數，沒有細節                                                                             |
| Long Animation Frames（LoAF）              | 實際使用時回報超過 50 毫秒的 frame，含造成它的 script 與強制樣式／排版的時間 [W9]                                                                            | 門檻 50 毫秒，比 16 毫秒的預算粗得多                                                           |
| Event Timing / INP                         | 每次互動的輸入延遲、處理時間、呈現延遲 [W10]                                                                                                                 | `duration` 以 8 毫秒為單位；`durationThreshold` 最低 16 毫秒，預設只緩衝 104 毫秒以上 [W10]    |
| CPU 節流                                   | 在快機器上重現慢機器的卡頓 [W1][W2]；DevTools 能先校正倍數 [W3]                                                                                              | 相對主機，不能正規化（見上）                                                                   |

另外一個要注意的計時細節：`performance.now()` 的解析度在一般頁面是 100 微秒（或更粗），只有跨來源隔離（cross-origin isolated）的頁面是 5 微秒 [W8]。Kushi 量的單次工作若只有零點幾毫秒，解析度本身就是不小的誤差。

## 對 Kushi 的建議

### 方向 (a)：數 DOM 改動數，長短筆記要相等

**同意，業界有先例**（CodeMirror 的重用測試 [C2]–[C5]）。補三點：

1. **定義清楚「改動數」。** `MutationObserver` 一筆 `childList` 紀錄可以帶很多個 `addedNodes`／`removedNodes`，一次 `replaceChildren` 換掉整份文件也只有一筆紀錄 [W7]。所以要數「被加入、被移除的節點數 + `characterData` 紀錄數 + `attributes` 紀錄數」，不能只數紀錄筆數，否則整篇重畫會被算成 1。
2. **加上「沒動到的行，DOM 節點還是同一個」的斷言。** 這是 CodeMirror 的做法 [C2][C4]，失敗時比「數字不相等」更能直接說明哪裡多畫了。
3. **它抓不到兩類回歸，要靠別的指標補。** 一是跟 DOM 無關的 O(n) 工作（每次輸入重新解析整篇、重算全部行的樣式、把整篇轉字串），DOM 改動數不變；這要靠方向 (b)。二是一次改動引起整份文件的樣式重算或排版；`MutationObserver` 只記到一筆。後者可以在 Chromium 裡錄 trace，數輸入期間 `UpdateLayoutTree` 的 `elementCount` 與 `Layout` 的 `dirtyObjects` 總和 [W6]，同樣要求長短筆記相等或接近。這也是計數，不受機器影響；代價是要解析 trace，而且欄位是 Chromium 內部格式（建議先做 1、2，等真的遇到這類回歸再加，推測）。

### 方向 (b)：長短筆記的時間中位數比值小於 2

**同意，但照下面的方式做，雜訊與誤判會小很多：**

1. **交錯量。** 不要先量完 30 次長筆記再量 30 次短筆記，而是長、短、長、短輪流（或每輪交換先後），讓 runner 上的負載變化同時影響兩邊。Quansight 的資料裡，交錯讓誤報少了一半以上 [G1]；Lexical、tachometer、Pinpoint 都這樣做 [L2][R5][B4]。
2. **拉大長短的差距。** 如果短筆記是一千字、長筆記是一萬字，O(n) 的實作比值約 10，O(1) 約 1，門檻 2 離兩邊都遠。但如果固定成本（例如強制排版、選取同步）佔大部分，O(n) 的部分被稀釋，比值可能只有 1.5。差距越大越安全；可以考慮再加一個十萬字的情境（推測，要實際量過才知道 Kushi 的固定成本多大）。
3. **處理太小的數字。** 短筆記的單次工作可能只有零點幾毫秒，接近 `performance.now()` 的 0.1 毫秒解析度 [W8]。可以把多次輸入的時間加總後再比，或照 Lexical 的寫法給一個絕對寬限：`長 < 短 × 2 + 0.5ms` [L2]。
4. **用中位數，並保留足夠樣本。** 中位數比 p95 穩定；p95 的 30 個樣本裡只有一兩個點決定結果。

方向 (a) 與 (b) 互補：(a) 抓「多畫了 DOM」，(b) 抓「做了跟長度成正比的工作」，(a) 的第 3 點抓「多算了樣式與排版」。

### 絕對毫秒的 benchmark：只報告，在參考機器上跑

1. **建議手動跑，不要每個 PR 在 GitHub 的共用 runner 上跑。** 共用 runner 的絕對時間跟參考機器無關，同一個 job 裡的相對比較也有約 ±5%（標準差）、偶爾到 ±40% 的雜訊 [G1]。把這種數字放在每個 PR 上，讀的人分不出是真的還是雜訊。VS Code 在共用 runner 上也只做手動觸發的同機比較 [V1]。
2. **什麼時候跑：** 改動 `src/editor/` 裡處理輸入、渲染、選取的程式時，以及發版前，在參考機器上跑一次，把結果（含機器規格與瀏覽器版本）貼進 PR 描述。這跟 Firefox、Chromium、rustc-perf、SQLite「送出前手動跑 try」的做法一致 [M2][B4][N1][N4]。可以寫進 `docs/agents/testing.md`，讓 agent 碰到這類改動時記得跑。
3. **如果之後想要自動化：** 有固定的自架機器時再做 nightly 或 merge 後的連續量測；沒有的話，可以參考 Lit 做「PR vs main、同一個 job、交錯跑、只留言不擋」[R3]，但要接受它只回答「比 main 慢多少」，不回答「是否在 16 毫秒內」。以 Kushi 現在的規模，建議先不做（推測，看維護成本）。
4. **可以考慮保留一個很寬的絕對上限當保險。** 例如單次工作小於 50 毫秒（LoAF 認定「長 frame」的門檻 [W9]）。這種上限在慢機器上也幾乎不會誤報，但能擋下災難性的回歸（例如每次按鍵重畫整篇）。這不是業界常見做法，是推測的折衷，要不要做看你對「CI 裡完全沒有時間門檻」放不放心。

### 除錯

- 在編輯器的幾個階段（處理 `beforeinput`、更新模型、渲染、同步選取）加 `performance.mark/measure`。平常不影響行為，錄 trace 時會出現在自訂軌道上，人和 agent（chrome-devtools-mcp 的 `performance_analyze_custom_track`）都能看 [W14]。
- 效能測試失敗時，在同一個測試裡用 `cdp()` 送 `Tracing.start`／`Tracing.end` 錄一份 trace 存檔，丟進 DevTools Performance 面板或 Perfetto 看 [W11][W13][W15]。
- 想重現「舊機器卡頓」時，用 DevTools 的 CPU 節流（先校正）[W3]，但不要拿它當 CI 的正規化。

## 來源

CodeMirror：

- [C1] codemirror/view `fbff59b`（repo 裡沒有 benchmark）— https://github.com/codemirror/view/tree/fbff59ba004d80d8c914f64c42586387b08706ac
- [C2] 「redraws lazily」— https://github.com/codemirror/view/blob/fbff59ba004d80d8c914f64c42586387b08706ac/test/webtest-draw.ts#L68-L78
- [C3] 「only draws visible content」— https://github.com/codemirror/view/blob/fbff59ba004d80d8c914f64c42586387b08706ac/test/webtest-draw.ts#L95-L108
- [C4] 「reuses line nodes」— https://github.com/codemirror/view/blob/fbff59ba004d80d8c914f64c42586387b08706ac/test/webtest-draw.ts#L347-L357
- [C5] 「reuses mark nodes」— https://github.com/codemirror/view/blob/fbff59ba004d80d8c914f64c42586387b08706ac/test/webtest-draw-decoration.ts#L201-L208
- [C6] codemirror/dev `c010426`（repo 裡沒有 benchmark）— https://github.com/codemirror/dev/tree/c010426d06689a7115aa9df08425126b6d3ead2f

ProseMirror：

- [P1] `demo/bench/index.js` — https://github.com/ProseMirror/prosemirror/blob/c7f2f1d7bde70728dfedaa68ca8f5fc3dffa17cc/demo/bench/index.js
- [P2] `demo/bench` 的修改紀錄（最後一次 2016-12-02）— https://github.com/ProseMirror/prosemirror/commits/c7f2f1d7bde70728dfedaa68ca8f5fc3dffa17cc/demo/bench

VS Code / Monaco：

- [V1] `chat-perf.yml`（`workflow_dispatch`、`ubuntu-latest`）— https://github.com/microsoft/vscode/blob/21c0903dad8b20a8617300fe95acf7177f085658/.github/workflows/chat-perf.yml#L3-L43 、L208–L215
- [V2] 取 `LayoutCount`、`RecalcStyleCount` — https://github.com/microsoft/vscode/blob/21c0903dad8b20a8617300fe95acf7177f085658/scripts/chat-simulation/test-chat-perf-regression.js#L434 、L701、L823–L824、L907–L909
- [V3] 回歸判定（中位數變化 + Welch t 檢定）— https://github.com/microsoft/vscode/blob/21c0903dad8b20a8617300fe95acf7177f085658/scripts/chat-simulation/test-chat-perf-regression.js#L1044-L1070
- [V4] 門檻設定 `config.jsonc` — https://github.com/microsoft/vscode/blob/21c0903dad8b20a8617300fe95acf7177f085658/scripts/chat-simulation/config.jsonc
- [V5] chat-perf 的說明 `SKILL.md` — https://github.com/microsoft/vscode/blob/21c0903dad8b20a8617300fe95acf7177f085658/.github/skills/chat-perf/SKILL.md
- [V6] `scripts/code-perf.js` — https://github.com/microsoft/vscode/blob/21c0903dad8b20a8617300fe95acf7177f085658/scripts/code-perf.js
- [V7] microsoft/monaco-editor `e9e9150`（repo 裡沒有 benchmark）— https://github.com/microsoft/monaco-editor/tree/e9e9150579fa9c3681559eb8370e8df10d9f01b3

Lexical：

- [L1] `__bench__/README.md` — https://github.com/facebook/lexical/blob/7f9e67367896a0df4b2674a3cb5106452ec78287/packages/lexical/src/__bench__/README.md#L56-L64 、L185–L192
- [L2] `BlockIdExtension.perf.test.ts` — https://github.com/facebook/lexical/blob/7f9e67367896a0df4b2674a3cb5106452ec78287/packages/lexical-extension/src/__tests__/unit/BlockIdExtension.perf.test.ts#L10-L19 、L207、L223、L309–L315
- [L3] `TypingPerfPlugin` — https://github.com/facebook/lexical/blob/7f9e67367896a0df4b2674a3cb5106452ec78287/packages/lexical-playground/src/plugins/TypingPerfPlugin/index.ts

Chromium：

- [B1] How Chrome Measures Performance — https://github.com/chromium/chromium/blob/38201f8c4d3d09b2f0dcd516e9515a9dc0a95c05/docs/speed/how_does_chrome_measure_performance.md#L19-L49
- [B2] The perf waterfall — https://github.com/chromium/chromium/blob/38201f8c4d3d09b2f0dcd516e9515a9dc0a95c05/docs/speed/perf_waterfall.md#L20-L40
- [B3] Bisecting Performance Regressions — https://github.com/chromium/chromium/blob/38201f8c4d3d09b2f0dcd516e9515a9dc0a95c05/docs/speed/bisects.md#L1-L9
- [B4] Perf Try Bots — https://github.com/chromium/chromium/blob/38201f8c4d3d09b2f0dcd516e9515a9dc0a95c05/docs/speed/perf_trybots.md#L1-L21
- [B5] 實驗室的平台清單 — https://github.com/chromium/chromium/blob/38201f8c4d3d09b2f0dcd516e9515a9dc0a95c05/docs/speed/perf_lab_platforms.md
- [B6] 效能儀表板的變動偵測 `find_change_points.py` — https://github.com/catapult-project/catapult/blob/6fd8bbe723677254ff1130a1a416988b8b3e285e/dashboard/dashboard/find_change_points.py#L1-L20 、L70–L95
- [B7] Blink perf tests 說明 — https://github.com/chromium/chromium/blob/38201f8c4d3d09b2f0dcd516e9515a9dc0a95c05/docs/speed/benchmark/harnesses/blink_perf.md
- [B8] Speedometer 3 About — https://github.com/WebKit/Speedometer/blob/a9ba16a2e6536c0d0aa44d3af271154d96ba12d0/about.html#L53 、L78–L86
- [B9] Speedometer `params.mjs`（`measurementMethod`）— https://github.com/WebKit/Speedometer/blob/a9ba16a2e6536c0d0aa44d3af271154d96ba12d0/resources/shared/params.mjs#L17-L22
- [B10] crossbench README — https://chromium.googlesource.com/crossbench/+/refs/heads/main/README.md （網站擋了自動抓取，內容取自搜尋摘要與 PyPI 頁面 https://pypi.org/project/crossbench/ ）

Firefox：

- [M1] Performance Sheriffing — https://github.com/mozilla-firefox/firefox/blob/fe174cf273ba9ec243633da2d4f32cebae81fdbd/testing/perfdocs/generated/perf-sheriffing.md#L134-L136 、L174、L683、L722、L800–L804（線上版 https://firefox-source-docs.mozilla.org/testing/perfdocs/perf-sheriffing.html ）
- [M2] Performance Testing in a Nutshell — https://github.com/mozilla-firefox/firefox/blob/fe174cf273ba9ec243633da2d4f32cebae81fdbd/testing/perfdocs/generated/perftest-in-a-nutshell.md#L62 、L117、L138、L194
- [M3] Treeherder `perf/alerts.py` — https://github.com/mozilla/treeherder/blob/69bd5221b43fa28e12198f337dc9c26160075830/treeherder/perf/alerts.py#L344-L390 、L448、L520–L540

React、Lit、tachometer：

- [R1] React `scripts/bench/README.md` — https://github.com/facebook/react/blob/bd1b10d8245dafb4aa78bd459ea546464fd0faa0/scripts/bench/README.md
- [R2] React sizebot — https://github.com/facebook/react/blob/bd1b10d8245dafb4aa78bd459ea546464fd0faa0/.github/workflows/runtime_sizebot_comment.yml 、https://github.com/facebook/react/blob/bd1b10d8245dafb4aa78bd459ea546464fd0faa0/.github/workflows/runtime_build_and_test.yml#L7-L13
- [R3] Lit `benchmarks.yml` 與 tachometer 設定 — https://github.com/lit/lit/blob/b17fb14470c69a68205c10b69451883da07f4dde/.github/workflows/benchmarks.yml 、https://github.com/lit/lit/blob/b17fb14470c69a68205c10b69451883da07f4dde/packages/benchmarks/lit-html/kitchen-sink/tachometer.json
- [R4] Lit `benchmarks-report.yaml` — https://github.com/lit/lit/blob/b17fb14470c69a68205c10b69451883da07f4dde/.github/workflows/benchmarks-report.yaml
- [R5] tachometer README（repo 已封存）— https://github.com/google/tachometer/blob/705d64846f8ffc67981eab9fb240cf2cb222d6db/README.md#L60-L110 、L861–L862

計數型指標：

- [N1] rustc-perf `collector/README.md` — https://github.com/rust-lang/rustc-perf/blob/854653453cbb7e921df50e0726f34bb8d4b0bb36/collector/README.md#L45-L69
- [N2] rustc-perf `docs/deployment.md` — https://github.com/rust-lang/rustc-perf/blob/854653453cbb7e921df50e0726f34bb8d4b0bb36/docs/deployment.md#L3
- [N3] rustc-perf `docs/comparison-analysis.md` — https://github.com/rust-lang/rustc-perf/blob/854653453cbb7e921df50e0726f34bb8d4b0bb36/docs/comparison-analysis.md#L38-L51
- [N4] SQLite `test/speedtest.md` — https://github.com/sqlite/sqlite/blob/78a3a3bfe7aaedced579e98c0547c423392986a0/test/speedtest.md
- [N5] SQLite `test/speedtest.tcl` — https://github.com/sqlite/sqlite/blob/78a3a3bfe7aaedced579e98c0547c423392986a0/test/speedtest.tcl#L224-L251
- [N6] CodSpeed README（廠商說法）— https://github.com/CodSpeedHQ/codspeed/blob/8914597c7c9d91cde1cdd52f6559913072c234f1/README.md#L160-L197
- [N7] codspeed-node 的 V8 旗標 — https://github.com/CodSpeedHQ/codspeed-node/blob/1369ec1b0a60e102b76b9656d08762cadced358e/packages/core/src/introspection.ts#L20-L55

GitHub Actions 的雜訊：

- [G1] Jaime Rodríguez-Guerra，〈Is GitHub Actions suitable for running benchmarks?〉，Quansight Labs，2021-08-18 — https://github.com/Quansight-Labs/quansight-labs-site/blob/ac4154e61398143d0421bfe32d52733a7f4d8a16/posts/2021/08/github-actions-benchmarks.md （線上版 https://labs.quansight.org/blog/github-actions-benchmarks ）

規格與工具：

- [W1] CDP `Emulation.setCPUThrottlingRate` — https://github.com/ChromeDevTools/devtools-protocol/blob/1b97eb9c58ea55175768ffd82ce8f1155a9dd10c/pdl/domains/Emulation.pdl#L242
- [W2] Blink `ThreadCPUThrottler` — https://github.com/chromium/chromium/blob/38201f8c4d3d09b2f0dcd516e9515a9dc0a95c05/third_party/blink/renderer/platform/scheduler/common/thread_cpu_throttler.cc#L128-L170 、L206–L218
- [W3] DevTools 的 CPU 節流校正 `CalibrationController.ts` — https://github.com/ChromeDevTools/devtools-frontend/blob/676d2f7eda03472c86f257098eca0ea76493fb31/front_end/panels/mobile_throttling/CalibrationController.ts#L18-L54
- [W4] Lighthouse `docs/throttling.md`（CPU Throttling）— https://github.com/GoogleChrome/lighthouse/blob/317a8e792219c37dc9054bb46d1c35f87ddf6434/docs/throttling.md#L114-L166
- [W5] CDP `Performance.getMetrics` — https://github.com/ChromeDevTools/devtools-protocol/blob/1b97eb9c58ea55175768ffd82ce8f1155a9dd10c/pdl/domains/Performance.pdl#L43 ；各指標的意義見 Puppeteer 文件 https://github.com/puppeteer/puppeteer/blob/2d611a8c6ee54069ec4436e679a59a6833cf010b/docs/api/puppeteer.metrics.md
- [W6] trace 事件 `UpdateLayoutTree.elementCount`、`Layout.dirtyObjects` — https://github.com/ChromeDevTools/devtools-frontend/blob/676d2f7eda03472c86f257098eca0ea76493fb31/front_end/models/trace/types/TraceEvents.ts#L2103-L2128
- [W7] DOM Standard：Mutation observers、`MutationRecord` — https://github.com/whatwg/dom/blob/362e8d2198404f52e6e122f122bc8b9161a56c55/dom.bs#L3974 、L4442–L4460（線上版 https://dom.spec.whatwg.org/#mutation-observers ）
- [W8] High Resolution Time：coarsen time — https://github.com/w3c/hr-time/blob/76c362ed3194d99d8563608be0bb6a73e06935b8/index.bs#L546-L565
- [W9] Long Animation Frames 規格 — https://github.com/w3c/long-animation-frames/blob/7bab976ca3494c9c6698b29f394751ecbb5715aa/index.bs#L102 、L141、L203
- [W10] Event Timing 規格 — https://github.com/w3c/event-timing/blob/5f30ea736293c000e382b9f7d5563f130bca2711/index.bs#L121 、L222–L224
- [W11] CDP `Tracing.start` — https://github.com/ChromeDevTools/devtools-protocol/blob/1b97eb9c58ea55175768ffd82ce8f1155a9dd10c/pdl/domains/Tracing.pdl#L126-L142
- [W12] Playwright `Browser.startTracing` — https://github.com/microsoft/playwright/blob/dcbcc870499b8c4f05da35d9a52cc9c930cc5b7a/docs/src/api/class-browser.md#L363-L372
- [W13] Vitest 瀏覽器模式的 `cdp()` — https://github.com/vitest-dev/vitest/blob/6b747fc286a25ffdabb799b0f977783cc29865b9/docs/api/browser/context.md#L204-L216
- [W14] chrome-devtools-mcp 的效能工具 — https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/09ccf1c00bcbe3fa8d4d89fd1313c6cca69bc0e9/docs/tool-reference.md#L290-L378
- [W15] Perfetto Trace Processor — https://github.com/google/perfetto/blob/9f8ad07b47360da22d4d41a6d78c0e5263382710/docs/analysis/trace-processor.md
