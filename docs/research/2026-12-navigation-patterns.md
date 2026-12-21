# 研究：在很深的目錄裡找到最近在寫的筆記

調查日期：2026-12-21。目的：Kushi 的側欄原本只有目錄樹，手機上更不適合一層一層展開目錄。想知道除了筆記軟體常見的做法，其他要處理「很深的階層＋最近、常用的東西」的產品（檔案管理、IDE、瀏覽器、媒體庫、郵件）怎麼做，作為電腦與手機共用一套導航結構的參考。

範圍：下面這些做法在討論裡已經比較過，不再列入：側欄切換「最近｜目錄」、Obsidian 式側欄頂端的圖示分頁、側欄上下兩段（VS Code 檔案總管的「開啟的編輯器」加目錄樹、Finder 側欄）、三欄「來源 → 清單 → 內容」（Bear、Apple 備忘錄、Ulysses）、目錄樹加「最近 N 天修改」的篩選、把最近清單放在主區的一頁、手機底部分頁、手機一層一頁的目錄、Bear 式的最近修改清單。

來源規則：優先用官方文件、官方部落格或 changelog；第三方的設計分析與報導另外標出。來源編號見文末。這份研究只讀資料，沒有實際操作這些產品，「放進 Kushi」的部分是推測。

## 結論摘要

- **只有「篩選鈕加最近清單」（模式 8）把「最近」和「目錄」合成同一張清單**，不用在兩者之間切換，也不用多一欄：清單永遠照最近修改排，目錄變成清單上方的篩選鈕。電腦的側欄和手機的筆記分頁可以是同一個元件，只差寬度。它的缺點是只適合淺層；Kushi 改成「一排是目前所在的路徑、一排是下一層的子目錄」，層數就不受限。
- **快速切換的空白狀態就是最近（模式 1）**，負責「知道名字的那篇」。Kushi 的快速切換沒打字時已經列出最近打開的筆記。
- **可以點的麵包屑加同層下拉（模式 3）**，負責「旁邊那篇」：不開側欄也能看同一個目錄的其他筆記、往上一層。平常只是一行淡字，符合「打字時一切退到背景」。
- **三者分工**：篩選鈕清單找最近在做的、麵包屑找旁邊的、快速切換找知道名字的。完整的目錄樹保留，但退成次要入口。
- **次佳**：Zoom／Hoist（模式 5），把一個子目錄當成整個範圍，之後可以長成有名字的工作集（模式 6）。
- **不建議**：空間白板（模式 13）當導航；Frecency（模式 2）的排序難以解釋；以日誌為入口（模式 11）隱含一種方法論，只能當選項。

## Kushi 的選擇

這份研究之後，討論定案的方向：

- 側欄和手機的筆記分頁用篩選鈕加最近修改的清單，清單照今天、過去 7 天、本月、今年、更早分組（模式 8 加模式 12）。
- 頂列的麵包屑每一段都可以點，跳出同一層的子目錄和筆記（模式 3）。
- 快速切換照舊，空白時列最近打開的筆記（模式 1）。
- 目錄樹留在側欄的「瀏覽目錄…」後面。
- 不做 Frecency；Zoom／Hoist 和工作集先不做，等實際用過篩選鈕再說。

## 比較表

| #   | 模式                   | 解決「最近」 | 解決「目錄」  | 電腦           | 手機              | 打字時退到背景 |
| --- | ---------------------- | ------------ | ------------- | -------------- | ----------------- | -------------- |
| 1   | 快速切換的空白態是最近 | ✔            | ✔（搜尋）     | 浮層           | 下拉或點標題      | 很合           |
| 2   | Frecency 排序          | ✔（常用）    | —             | 排序方式       | 排序方式          | 沒有畫面       |
| 3   | 麵包屑加同層下拉       | —            | ✔（附近）     | 頂列           | 標題列 → 底部面板 | 很合           |
| 4   | Miller columns         | —            | ✔（深層）     | 整理用的模式   | 一層一頁的變形    | 常駐的話不合   |
| 5   | Zoom／Hoist            | 間接         | ✔（縮小範圍） | 側欄頂端的範圍 | 首頁的範圍        | 合             |
| 6   | 工作集                 | 間接         | ✔（跨目錄）   | 下拉切換       | 左右滑            | 合，但要設定   |
| 7   | 釘選加自動退場         | ✔            | —             | 側欄           | 首頁              | 合             |
| 8   | 篩選鈕                 | ✔            | ✔（淺層）     | 側欄           | 筆記分頁          | 合             |
| 9   | 儲存的搜尋             | ✔            | ✔（查詢）     | 側欄頂端       | 變成篩選鈕        | 合             |
| 10  | 預測的快速存取卡片     | ✔            | —             | 空白的主區     | 首頁頂端          | 合             |
| 11  | 以日誌為入口           | ✔（時間）    | —             | 啟動頁         | 啟動頁            | 很合           |
| 12  | 時間尺度               | ✔（較久）    | —             | 清單分組       | 分組加捲軸        | 合             |
| 13  | 空間白板               | —            | —             | —              | —                 | 不合           |

## 各模式

### 1. 快速切換的空白狀態就是最近

- **代表**：JetBrains 的 Recent Files（⌘E）與 Recent Locations（⌘⇧E）[J1]；Things 的 Quick Find，Mac 上直接打字、手機上在清單往下拉就出現 [T1][T2]。
- **怎麼運作**：按快速鍵跳出浮動清單，還沒打字時列出最近開過的檔案，再按一次只剩改過的；一打字就變成全庫比對。Recent Locations 每列還附上當時看的那幾行。
- **解決什麼**：「最近」和「全部」是同一個入口，側欄不用留位置。
- **代價**：要記得快速鍵或手勢，新使用者發現不了；不適合「不知道要找什麼，想逛逛」。
- **放進 Kushi**：快速切換已經這樣做（最近打開的筆記，見 GLOSSARY）。手機上是搜尋分頁的空白狀態。

### 2. Frecency：次數乘上新近度

- **代表**：Firefox 網址列的排序 [M1][M2]，Mozilla 有改成指數衰減的提案 [M3]；zoxide、Raycast 這類啟動器。
- **怎麼運作**：每次造訪加分，分數隨時間衰減，清單照分數排，不只照時間。
- **解決什麼**：純粹的最近修改會被剛碰過一次的筆記洗掉；每天都打開的筆記會一直留在前面。
- **代價**：排序看不出道理，使用者不知道為什麼 A 排在 B 前面；要記錄打開的紀錄。
- **放進 Kushi**：不是一個畫面，而是一種排序。Kushi 決定先不用，清單只照修改時間排。

### 3. 可以點的麵包屑加同層下拉

- **代表**：VS Code 編輯器上方的 breadcrumbs，點任一段跳出同一層的檔案 [V1]；Windows 檔案總管的網址列、Finder 的路徑列；iOS 14 起長按返回鍵列出走過的每一層 [I1][I2]。
- **怎麼運作**：筆記上方顯示 `projects › 搬家 › 打包清單`，點「搬家」跳出它底下的筆記和子目錄，可以再往下鑽。
- **解決什麼**：不開側欄也能在目錄裡橫移。目錄結構以「這篇筆記在哪」的形式出現，不是整棵樹。
- **代價**：只適合在附近移動；目錄裡的東西很多時，下拉會很長。
- **放進 Kushi**：電腦上是頂列的麵包屑，沉浸時跟著頂列淡出；手機上點標題列，從底部拉起同樣的清單。

### 4. Miller columns（欄位檢視）

- **代表**：Finder 與 iPadOS 檔案 app 的欄位檢視 [A1][A2]。
- **怎麼運作**：每一層一欄，往右展開，整條路徑同時看得到。
- **解決什麼**：四、五層深的目錄比樹狀好讀，不會縮排到看不見。
- **代價**：很佔寬度，而且只解決目錄，不解決最近。
- **放進 Kushi**：不適合常駐的側欄；之後如果需要整理大量檔案，可以當全畫面的整理模式。

### 5. Zoom／Hoist：把子目錄當成整個範圍

- **代表**：Workflowy 點圓點放大 [W1][W2]，Logseq、Dynalist 的 zoom，OmniOutliner 的 hoist。
- **怎麼運作**：在一個節點上放大，畫面只剩它和底下的東西，上方有麵包屑可以退出。
- **解決什麼**：這陣子只在一個專案目錄裡工作時，側欄、最近清單、搜尋都只看那裡。
- **代價**：多一個「現在在哪個範圍」的狀態，忘了自己在範圍裡時會找不到東西。
- **放進 Kushi**：篩選鈕的篩選目錄已經有一部分這個效果（只影響側欄清單）。讓搜尋也受範圍限制的做法先不做。

### 6. 工作集／情境

- **代表**：Eclipse 的 working sets [E1][E2]；Arc 的 Spaces，每個 Space 有自己的釘選與今天 [R1]。
- **怎麼運作**：使用者自己命名幾組「一組目錄」，切換工作集時只顯示那幾個。
- **解決什麼**：和 Zoom 很像，但可以跨目錄，例如「寫作」包含 `projects/書稿` 和 `resources/閱讀筆記`。
- **代價**：要事先設定；新增的目錄不會自動加進工作集。
- **放進 Kushi**：可以看成存起來的 Zoom，等有需要再做。

### 7. 釘選加自動退場

- **代表**：Arc 瀏覽器，釘選的分頁一直留著，沒釘選的分頁閒置一段時間後自動封存，可以從 Archive 找回 [R2][R3]。
- **怎麼運作**：側欄上面是自己釘的，下面是最近開過的，過幾天自己消失。
- **解決什麼**：最近清單不會無限長，使用者不用整理。
- **代價**：自動消失讓人不安，要很容易找回來。
- **放進 Kushi**：釘選之後會做。最近修改的清單照時間分組，舊的自然往下沉，不需要自動消失。

### 8. 篩選鈕：一張清單、多種切法

- **代表**：Spotify 的 Your Library，2021 年改版拿掉分頁，改成清單上方可以疊加的篩選鈕 [S1][S2][S3]。
- **怎麼運作**：清單上方一排可以橫向捲動的小按鈕，點一個就篩選，選了之後出現下一層的按鈕。排序是另一個獨立的控制。
- **解決什麼**：不用在最近和目錄之間二選一：清單永遠照最近排，目錄是篩選條件，不是另一個畫面。
- **代價**：Spotify 的形式只適合兩、三層；按鈕一多要捲動。
- **放進 Kushi**：採用，但改成「路徑一排加下一層一排」，層數不限（見上方「Kushi 的選擇」）。

### 9. 智慧收藏／儲存的搜尋

- **代表**：Lightroom Classic 的 Smart Collections [L1]；Finder 的智慧型檔案夾；Superhuman 的 Split Inbox，收件匣頂端幾個由查詢定義的分段 [H1][H2]。
- **怎麼運作**：側欄上看起來像資料夾，其實是查詢，例如「某個目錄底下、7 天內改過」。
- **解決什麼**：「最近」本身就只是一個查詢，可以和收件匣、垃圾桶用同一種機制表示。
- **代價**：要有查詢語法和編輯的介面；自訂太多，側欄又會變亂。
- **放進 Kushi**：之後做查詢區塊時再考慮；屆時儲存的搜尋可以變成篩選鈕。

### 10. 預測的快速存取卡片

- **代表**：Google 雲端硬碟的 Quick Access，用機器學習預測接下來要開的檔案，頂端一排卡片附上理由 [G1][G2]。
- **怎麼運作**：目錄檢視上方 4–8 張卡片，例如「你昨天編輯過」。
- **解決什麼**：不用切換就看到最可能要開的幾篇；附上的理由讓排序看得懂。
- **代價**：猜錯時佔位置；一個人的筆記庫沒有「共同編輯者」這類訊號。
- **放進 Kushi**：不放側欄。之後可以考慮放在還沒打開筆記時的空白主區。

### 11. 以日誌為入口

- **代表**：Logseq 打開就在 Journals 頁，今天的日誌在最上面 [G3][G4]；Roam Research 的 Daily Notes。
- **怎麼運作**：打開 app 就在今天的日誌，其他筆記靠日誌裡的連結和反向連結到達。
- **解決什麼**：手機上最常做的是記一下，日誌就是落點。
- **代價**：沒有從日誌連出去的筆記就到不了；強烈暗示一種方法論。
- **放進 Kushi**：違反「規範留在使用者心中」，最多當成「啟動時打開哪裡」的選項。

### 12. 時間尺度

- **代表**：Apple 照片的年、月、日檢視，側邊有可以拖曳的時間捲軸 [P1][P2]；Day One 的行事曆檢視。
- **怎麼運作**：同一批內容依時間分組，可以在年、月、日之間縮放。
- **解決什麼**：把「最近」延伸成「上個月在寫什麼」，人對時間的記憶常比對目錄的記憶強。
- **代價**：筆記沒有照片那種視覺預覽，年、月的層級只會是一堆標題。
- **放進 Kushi**：採用為清單的分組方式，不做成另一個畫面。

### 13. 空間白板（不建議）

- **代表**：Heptabase 的白板地圖 [B1][B2]。
- **怎麼運作**：用位置記住筆記，縮放、平移來找東西。
- **代價**：要手動排版；幾千篇筆記放不上去；手機上難用。
- **放進 Kushi**：不當導航。白板之後會做，但它是一種筆記，不是找筆記的方式。

## 來源

- [J1] JetBrains：Recent files and changes — https://www.jetbrains.com/help/idea/recent-files-and-changes.html
- [T1] Cultured Code：The Quick Find Update — https://culturedcode.com/things/blog/2019/12/the-quick-find-update/
- [T2] 9to5Mac：Things 3.6 Type Travel（第三方報導）— https://9to5mac.com/2018/05/28/things-3-6-type-travel-ipad-keyboard/
- [M1] Firefox source docs：Ranking — https://firefox-source-docs.mozilla.org/browser/urlbar/ranking.html
- [M2] Firefox source docs：Ranking (Legacy) — https://firefox-source-docs.mozilla.org/browser/urlbar/ranking-legacy.html
- [M3] Mozilla wiki：指數衰減的 frecency 提案 — https://wiki.mozilla.org/User:Jesse/NewFrecency
- [V1] VS Code：Code Navigation（Breadcrumbs）— https://code.visualstudio.com/docs/editing/editingevolved
- [I1] sarunw：iOS 14 navigation history stack（第三方）— https://sarunw.com/posts/what-should-you-know-about-navigation-history-stack-in-ios14/
- [I2] Tom's Guide：back button history（第三方）— https://www.tomsguide.com/how-to/how-to-use-back-button-history-on-iphone
- [A1] Apple HIG：Column views — https://developer.apple.com/design/human-interface-guidelines/column-views
- [A2] Mac 使用手冊：Finder 的顯示方式 — https://support.apple.com/guide/mac-help/mchldaafb302
- [W1] Workflowy：Bullets — https://workflowy.com/help/bullets.md
- [W2] Workflowy：Navigate around — https://beta.workflowy.com/help/navigate-around
- [E1] Eclipse：Working Sets — https://help.eclipse.org/latest/topic/org.eclipse.platform.doc.user/concepts/cworkset.htm
- [E2] Eclipse：Package Explorer — https://help.eclipse.org/latest/topic/org.eclipse.jdt.doc.user/reference/views/ref-view-package-explorer.htm
- [R1] Arc：Cure tab overload — https://start.arc.net/cure-tab-overload
- [R2] Arc Help Center：Auto Archive — https://resources.arc.net/hc/en-us/articles/19228855311127
- [R3] Arc 功能說明 — https://browserinc.notion.site/Features-9345b6bf346346d2badc69f0b1749441
- [S1] Spotify Newsroom：新的 Your Library — https://newsroom.spotify.com/2021-04-29/listeners-can-explore-their-spotify-collections-faster-and-easier-with-a-new-your-library-2/
- [S2] Jorge Arango：Spotify's Your Library redesign（第三方的資訊架構分析）— https://jarango.com/2021/05/01/spotifys-your-library-redesign/
- [S3] Engadget（第三方報導）— https://www.engadget.com/spotify-your-library-redesign-dynamic-filters-130056666.html
- [L1] Adobe：Smart Collections criteria — https://helpx.adobe.com/lightroom-classic/help/smart-collections-criteria-in-lightroom-classic.html
- [H1] Superhuman：Split Inbox Basics — https://help.superhuman.com/hc/en-us/articles/38449611367187-Split-Inbox-Basics
- [H2] Superhuman：Custom Split Inboxes — https://help.superhuman.com/hc/en-us/articles/38458483333907-Custom-Split-Inboxes
- [G1] Google Research：Quick Access in Drive — https://research.google/blog/quick-access-in-drive-using-machine-learning-to-save-you-time/
- [G2] Google Blog：Save time with Quick Access — https://blog.google/products-and-platforms/products/workspace/save-time-with-quick-access-in-drive/
- [G3] Logseq 論壇：How to get started with Logseq's Journals page（社群）— https://discuss.logseq.com/t/how-to-get-started-with-logseqs-journals-page/8432
- [G4] Logseq blog：Automated daily template — https://blog.logseq.com/how-to-set-up-an-automated-daily-template-in-logseq
- [P1] Apple 照片使用手冊：瀏覽照片 — https://support.apple.com/guide/photos/pht56eafa987/mac
- [P2] TechCrunch：iOS 13 照片改版（第三方報導）— https://techcrunch.com/2019/06/03/photos-on-iphone-is-about-to-look-completely-different
- [B1] Heptabase Public Roadmap — https://wiki.heptabase.com/roadmap
- [B2] DEV：Heptabase review（第三方）— https://dev.to/pickuma/heptabase-review-visual-note-taking-for-thinking-through-problems-5daa
