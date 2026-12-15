# 研究：Vercel 的 UI SDK 能不能讓 agent 測 UI 更快、更穩

調查日期：2026-12-15。目的：使用者過去的專案裡，agent 操作 UI 來測試很慢，瀏覽器測試也常常不穩定（flaky）。想知道 Vercel 新出的「UI SDK」能不能解決這兩個問題，讓 agent 幫忙測 UI 時有更有效、更穩定的操作與測試方式；也看看這類工具放進 Kushi 現有的測試流程合不合適。

來源規則：只用一手來源，也就是官方文件、原始碼與 README（連結固定在調查當天的 commit）、官方部落格或 changelog、維護者本人的公開文章。來源若是工具本身的廠商，它對自家效能的宣稱標「廠商說法」；論壇上身分無法確認的人的說法標「社群說法」；我自己的推論標「推測」。來源編號見文末。v0 的文件網站（v0.app）擋了自動抓取，改讀 Vercel 在 GitHub 上的 `v0-sdk` README。這份研究只讀資料，沒有安裝或執行任何下載來的套件，所以文中所有速度、token 數字都是引用，不是自己量的。

## 結論摘要

- **「Vercel 的 UI SDK」指的是 vercel-labs 在 2026-11-12 發布的 UI SDK（`@ui-sdk/*`，網站 ui-sdk.dev，repo `vercel-labs/ui`）**，名稱完全對得上，也是 Vercel 這陣子唯一叫「UI SDK」的新東西 [U1][U2]。它是一套元件行為（behavior）函式庫，外加一個「agent bridge」：頁面上用 UI SDK 做的元件，agent 可以用 `snapshot`／`query`／`act` 三個工具直接讀狀態、呼叫動作，不必點擊和打字 [U3][U4]。容易混淆的另外幾個：AI SDK UI（`useChat` 等聊天 hook）、json-render（生成式 UI）、v0、Vercel MCP，都跟「agent 測 UI」無關；真正跟痛點直接相關、而且能用在任何網頁上的是同為 vercel-labs 的 **agent-browser**（給 agent 用的瀏覽器自動化 CLI）。所以下面兩個都深入看。
- **速度：UI SDK 的 agent bridge 在它自己的 benchmark 裡少了 88% 的工具呼叫、91–92% 的 token、快了 75–77%**（17 次呼叫、約 55 秒 → 2 次呼叫、13 秒），但這是廠商說法，只有一個設定頁任務、每組三次 [U3][U5]。省下來的主因是「一次 `act` 做完多個步驟、不用每步重讀整棵 accessibility tree」。代價是它**只看得到 UI SDK 元件**，而且 `act` **直接呼叫元件的 API，不模擬滑鼠和鍵盤** [U4][U6]。拿它「測 UI」，測到的是元件狀態機，不是使用者真正的操作路徑。
- **穩定性：UI SDK 與 agent-browser 都不是測試框架，解決不了回歸測試的 flaky。** 它們改善的是 agent 臨場探索時「找不到元素、點錯、讀太多」的問題。可重跑的回歸測試要穩，靠的仍是 Playwright／Vitest browser mode 的 auto-waiting、web-first assertions（自動重試的斷言）、role-based locators 與測試隔離 [P1][P2][P5][V1]。agent 驅動的測試本身還多了一個不穩的來源：模型每次的決策都不一樣。
- **agent-browser 才是對「agent 操作 UI 很慢」比較通用的改善**：常駐的 daemon 讓瀏覽器在指令之間不必重開；snapshot 是精簡的 accessibility tree 文字，每個元素有 `@e1` 這樣的 ref；`-i` 只列可互動元素；`--observe` 把動作與動作後的差異 snapshot 合成一次回覆；`batch` 一次送多個指令 [A1][A2][A3]。官方宣稱 snapshot 約 200–400 token，而完整 DOM 是 3000–5000 token（廠商說法，沒有公開量測方法）[A4]。它的 repo 裡唯一的 benchmark 只比較自家兩版 daemon 的指令延遲，**沒有跟 Playwright MCP 或 Chrome DevTools MCP 正面比較的官方數據** [A5]。
- **務實的組合：讓 agent 用 accessibility tree 加 ref 的工具臨場探索與自我驗證，再把值得留下的流程固化成一般的瀏覽器測試。** Microsoft 的 `playwright-cli` 在這點上比 agent-browser 更順：每個動作都會印出對應的 Playwright 程式碼（例如 `page.getByRole('button', { name: 'Sign In' }).click()`），可以直接貼進測試 [W3]。
- **對 Kushi：UI SDK 現在不適用。** Kushi 沒有用 UI SDK 元件，編輯器是自己寫的 contenteditable，而 bridge 的 `act` 跳過輸入事件，正好繞過 Kushi 最需要測的 `beforeinput` 與 IME 組字路徑。agent-browser（或 `playwright-cli`）可以拿來改善「交給人之前先自己驗證」那一步的探索與截圖，但取代不了 Vitest browser mode 的測試，也模擬不了中文輸入法的組字。

## 第一步：「Vercel 的 UI SDK」指的是什麼

### 候選一覽

| 候選                               | 是什麼                                                                                                                                              | 跟「agent 測 UI 又慢又不穩」的關係                                                             |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **UI SDK**（`vercel-labs/ui`）     | 2026-11-12 發布、仍是 beta 的元件行為函式庫，支援 React、Vue、Svelte、Solid、Web Components、Angular；附一個讓 agent 讀寫元件的 bridge [U1][U2][U3] | **名稱對得上**。bridge 宣稱大幅減少 agent 操作頁面的步數與 token，但只對用 UI SDK 寫的頁面有效 |
| **agent-browser**                  | 2026-01 開始的 Rust CLI，讓 agent 一個指令一個指令地驅動瀏覽器，用 accessibility snapshot 加 ref 操作 [A1]                                          | **跟痛點最直接相關**，可用在任何網頁，Kushi 也能直接用                                         |
| **AI SDK UI**（`vercel/ai`）       | `useChat`、`useCompletion`、`useObject` 三個 hook，用來做聊天、補全、串流 JSON 的前端 [S1]                                                          | 無關：它是做 AI 聊天介面的工具，不是操作或測試 UI 的工具                                       |
| **json-render**（`vercel-labs`）   | 生成式 UI（generative UI）框架：模型產生 JSON spec，再依你定義的元件目錄渲染成 UI [S2]                                                              | 無關：方向相反，是讓模型「產生」UI，不是「操作」既有 UI                                        |
| **v0**                             | Vercel 的 AI 應用程式產生器；`v0-sdk` 是它的 Platform API 的 TypeScript SDK [S3]                                                                    | 無關：產生程式碼，不測試                                                                       |
| **Vercel MCP**（`mcp.vercel.com`） | Vercel 官方的遠端 MCP server：查文件、管理專案與部署、看部署 log、查 Web Analytics [S4]                                                             | 無關：不驅動瀏覽器                                                                             |

vercel-labs 在 2026 年新開的 repo 裡，另外查過 `screen-relay`（給人與 agent 的低延遲桌面串流）、`fast-link` 等，都沒有跟 UI 測試相關的 [S5]。

### 判斷

使用者說的「新的 vercel ui sdk」最可能是 **UI SDK**：產品名就叫 UI SDK，2026-11 才發布，宣傳重點正是「為 agent 而做」[U2]，而它的文件裡有一節 benchmark，主張 agent 用它的 bridge 操作頁面比用瀏覽器工具快很多 [U3]，這正是使用者想解決的事。

但 UI SDK 的 bridge 只對「用 UI SDK 元件寫的頁面」有效，而且原本的用途是讓 app 內建的助理（或瀏覽器內建的 agent，透過 WebMCP）幫使用者操作畫面 [U3][U7]，不是做測試。要讓 agent 在任何既有的網頁上「更快、更穩地操作」，Vercel 的對應產品是 **agent-browser**。所以下面兩個都深入：UI SDK 回答「使用者問的那個東西能不能用」，agent-browser 回答「Vercel 有沒有東西能解決這個痛點」。

## UI SDK 的 agent bridge

### 怎麼運作

在 app 裡建立一個 bridge（`createAgent()`），它會找出頁面上所有 UI SDK 元件，之後新建立的元件也會自動註冊 [U4]。agent 有三個工具（`agentTools` 提供名稱、描述與 JSON Schema，可以交給任何模型 SDK）[U4]：

- **`snapshot()`**：列出頁面上的元件、狀態和目前可以做的動作。例如一個輸入框是 `{"ref": "c1", "component": "input", "label": "Project name", "value": "Apollo", "actions": ["setValue", "clear"]}` [U4]。超過 100 個元件時只列前 100 個，其餘用 `query` 找。
- **`query()`**：在某個元件（例如 Select）裡找選項，或依文字找元件 [U4]。
- **`act({ steps })`**：一次送出多個步驟依序執行，例如 `{ ref: "Project name", action: "setValue", args: ["Atlas"] }`。`ref` 可以用 snapshot 的 `c1`，也可以直接用標籤文字（不分大小寫與重音）；名稱對到多個元件時，那一步會失敗並列出候選的 ref [U4][U6]。某一步失敗，後面的步驟就不跑，前面的不會回復 [U4]。

跟「操作 UI」有關、必須知道的限制，官方文件寫得很清楚：

- **只看得到 UI SDK 元件。** 一般的 `<a href>` 或 router 的連結不是 UI SDK 元件，agent 找不到也按不了，要改用 UI SDK 的 `Button` 渲染 [U4]。自己用 `definePrimitive` 寫的元件，加上 `agent` key 就會出現在 snapshot 裡 [U8]。
- **不模擬輸入。** 除了 `press`（按按鈕），「其他動作直接呼叫元件的 API，不模擬指標或鍵盤輸入」；文字輸入框仍可能發出 `input` 事件，bridge 也會觸發所屬 Field 的 blur 驗證 [U6]。
- **有自己的等待。** `press` 最多等 15 秒讓 UI SDK Button 的 action 完成；`set` 類動作如果值沒有變成要求的值，這一步就失敗並說明現在的值，所以「設好才存」可以放在同一次 `act` 的最後一步 [U6]。

### 官方的 benchmark（廠商說法）

任務是一個專案設定頁：改專案名稱、改可見度、把一位成員設成 admin、移除另一位並確認、在 Email 區塊開關兩個通知、存檔。畫面有三個分頁、24 位成員（每列一個選單）、一個確認對話框、一組 accordion 開關 [U5]。同一個畫面用不同元件庫各寫一份，用 Sonnet 透過 Claude Code 跑，每組三次取中位數，2026-11-24 跑的，每次都完成任務 [U5]。

| React                 | 工具呼叫 | 讀到的文字 | 時間 | Token  | 費用   |
| --------------------- | -------- | ---------- | ---- | ------ | ------ |
| Base UI + 瀏覽器工具  | 17       | 41.0k      | 56 s | 291.1k | $0.138 |
| Ark UI + 瀏覽器工具   | 19       | 39.8k      | 58 s | 330.3k | $0.143 |
| UI SDK + 瀏覽器工具   | 17       | 41.3k      | 59 s | 293.8k | $0.140 |
| UI SDK + agent bridge | 2        | 2.3k       | 13 s | 21.8k  | $0.021 |

Vue 與 Svelte 的結果幾乎一樣（瀏覽器工具 17 次呼叫、49–54 秒；bridge 2 次、13 秒）[U5]。幾點值得注意：

- **「瀏覽器工具」是仿 Playwright MCP 的實作**：accessibility tree 的 snapshot 加 ref，每個動作回傳新的 snapshot [U5]。不是 agent-browser，也不是截圖加座標。
- **差異來自工具，不是元件庫。** 同一個 UI SDK 畫面改用瀏覽器工具，花費跟其他元件庫差不多 [U3][U5]。換句話說，bridge 快的原因是「agent 直接讀到結構化的狀態、一次 `act` 做完六件事」，而不是 UI SDK 的元件本身比較好操作。
- 樣本小（每組三次、一個任務、一個模型），是廠商自己設計的任務。benchmark 的程式在 repo 裡可以自己跑 [U5]，但這份研究沒有執行。

### 它也附一套元件測試工具

`@ui-sdk/core/testing` 提供 `checkPattern`（依 WAI-ARIA 模式檢查 tabs、menu、dialog 等的角色、名稱、狀態與鍵盤操作）、`mount`、`type`／`keys`／`hover`／`drag`，以及 `settle`（等 microtask、一輪 timer、兩個 animation frame）[U9]。這是給「寫元件的人」測自己的 UI SDK primitive 用的單元測試工具，跟 agent 驅動 UI 是兩回事，也只適用於 UI SDK 的 primitive。

## agent-browser

### 怎麼運作

- **常駐 daemon。** CLI 把每個指令送給背景的 daemon，daemon 透過 Chrome DevTools Protocol（CDP）控制瀏覽器。瀏覽器在指令之間一直開著，預設閒置一小時才關，所以每一步只是一個短的 shell 呼叫 [A1]。預設用 Chrome for Testing；也能接上已經開著的 Chrome，或用 WebDriver BiDi 驅動 Firefox 150 以上 [A1][A6]。
- **Snapshot 與 ref。** `snapshot` 回傳精簡的 accessibility tree 文字，每個元素一個 ref，例如 `- link "Learn more" [ref=e1]`；`-i` 只留可互動元素，`-c` 去掉空的結構節點，`-d` 限制深度，`-s` 限定在某個 CSS selector 之下 [A2]。底層是 CDP 的 `Accessibility.getFullAXTree`，再另外掃一遍 DOM，把有 `cursor:pointer`、`onclick`、`tabindex` 或 `contenteditable` 但沒有互動角色的元素也加上 ref [A7]。
- **Ref 的生命週期。** DOM 節點還在，ref 就一直有效；節點被換掉時，只有當這個 ref 在當時的 snapshot 裡是唯一的，才會改用「同角色、同名稱」的元素，否則直接失敗；換頁後舊 ref 一律失效 [A2]。
- **等待。** `wait` 可以等 selector（可指定 visible／hidden／attached／detached）、文字、URL、load 狀態、任意 JS 條件或下載 [A3]。點擊不會等元素變得可點：目標被蓋住、隱藏、disabled 或在視窗外時**直接失敗**並說明原因（例如被哪個 consent banner 蓋住），由 agent 處理後重來 [A1][A3]。會引起捲動的指令會等捲動停下（最多 3 秒）[A3]。`--observe` 在動作後附上差異 snapshot，之前會盡量等這個動作發出的請求結束，最多 1.5 秒；文件明說這只是盡力而為，「不保證 DOM 已經渲染」[A3]。
- **省 token 的機制。** `snapshot --delta` 只回傳跟上一次的差異；`--observe` 讓動作與觀察合成一次呼叫；`batch` 一次送多個指令；`screenshot --if-changed` 畫面沒變就不回傳圖片 [A3][A8]。也有 `--annotate`，在截圖上標出對應 ref 的編號，給純文字 snapshot 看不懂的情況用 [A2]。

### 速度與 token 的數據

- 文件說 snapshot「約 200–400 token，完整 DOM 約 3000–5000 token」[A4]。這是廠商說法，沒有說明是哪種頁面、怎麼量的。
- repo 裡的 benchmark 只比較兩個版本的 agent-browser daemon（在 Vercel Sandbox 裡量 navigate、snapshot、click 等指令的延遲、冷啟動時間與記憶體），文件也說指令延遲主要是 CDP 的來回，各版本差異通常很小 [A5]。
- **沒有找到 Vercel 官方拿 agent-browser 跟 Playwright MCP、Chrome DevTools MCP 或截圖加座標正面比較的數據。** 網路上有不少第三方比較，但不是一手來源，這裡不引。

### 跟其他做法的差別

| 做法                          | agent 看到什麼                                                  | 怎麼指定目標                 | 等待                                                                     | 特點                                                                                  |
| ----------------------------- | --------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| 截圖加座標（computer use 類） | 圖片                                                            | 像素座標                     | 靠 agent 自己判斷                                                        | 每一步都要看圖，token 最多；座標隨版面、捲動、字型改變（推測）                        |
| Playwright MCP                | accessibility snapshot 加 ref，每個動作回傳新 snapshot [W1][U5] | ref                          | Playwright 的 actionability 檢查（推測：底層用 locator 執行動作）        | MCP 工具定義與 snapshot 都進 context；Microsoft 自己也建議 coding agent 改用 CLI [W1] |
| `playwright-cli`（Microsoft） | accessibility snapshot 加 ref，存檔而非全塞進 context [W2]      | ref 或 Playwright locator    | 同上（推測）                                                             | 每個動作印出等價的 Playwright 程式碼，可以直接變成測試 [W3]                           |
| Chrome DevTools MCP           | 頁面內容 snapshot，元素用 `uid` 指定 [W4]                       | uid                          | 底層用 Puppeteer，「自動等待動作的結果」；`wait_for` 等文字出現 [W4][W5] | 強項是 DevTools：效能 trace、網路、console、Lighthouse [W4]                           |
| agent-browser                 | 精簡 accessibility tree 文字加 ref [A2]                         | ref、CSS、文字、語意 locator | 明確的 `wait`；點不到就失敗，不自動重試 [A3]                             | 常駐 daemon、delta snapshot、`--observe`、`batch`；也有 MCP 模式 [A1][A3]             |
| UI SDK agent bridge           | 元件清單：標籤、值、可用動作 [U4]                               | 元件標籤或 ref               | `act` 內建：等 action 完成、檢查值有沒有變 [U6]                          | 步數與 token 最少；只限 UI SDK 元件，不經過真實的輸入事件 [U4][U6]                    |

## 第二步：能不能解決

### 問題一：速度與效率

agent 驅動 UI 時，時間花在這幾個地方（推測，依上面的 benchmark 推算）：

1. **模型的來回次數。** 每一步都是「模型想 → 呼叫工具 → 讀結果」。UI SDK 的 benchmark 裡，瀏覽器工具 17 次呼叫花了約 55 秒，平均一次約 3 秒，大部分是模型推理時間 [U5]。步數決定了時間的下限。
2. **每一步讀進來的東西。** 整棵 accessibility tree、完整 DOM 或截圖，每一步都讀一次，token 隨步數累加。benchmark 裡瀏覽器工具讀了約 40k 字元，總 token 約 290k [U5]。
3. **瀏覽器的啟動。** 每次都重新開瀏覽器（例如每次跑一支 Playwright script），冷啟動與載入頁面的時間會一再出現。
4. **頁面自己的等待**：載入、動畫、網路請求。

| 慢的原因       | UI SDK bridge                                                             | agent-browser                                                                        | 都不改善的部分                  |
| -------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------- |
| 來回次數       | **大幅改善**：一次 `act` 做完多個步驟，benchmark 從 17 次降到 2 次 [U5]   | 部分改善：`batch`、`--observe` 把動作與觀察合併 [A3]；但「看一眼、點一下」的本質不變 | 模型每次推理的延遲              |
| 每步的 token   | **大幅改善**：只回傳元件清單，benchmark 讀到的文字從約 40k 降到 2.3k [U5] | 改善：`-i`、`-c`、`-s`、delta snapshot（廠商說法，無正面比較數據）[A2][A3][A4]       | 頁面本身很大時，snapshot 還是大 |
| 瀏覽器啟動     | 不適用（bridge 跑在已經開著的頁面裡）                                     | 改善：daemon 常駐，瀏覽器在指令之間不關 [A1]                                         | 第一次啟動                      |
| 頁面自己的等待 | `act` 會等 action 完成，但不會讓頁面變快 [U6]                             | 不改善                                                                               | 載入、動畫、網路                |

**結論**：UI SDK 的 bridge 在它能用的範圍裡確實快很多，但前提是整個頁面都用 UI SDK 元件寫，而且你接受 agent 「呼叫元件 API」而不是「像使用者一樣操作」。這兩個條件對「測 UI」都很傷：既有專案要先換掉元件庫，測到的也不是真正的點擊與鍵盤路徑。agent-browser 對任何頁面都能用，改善的是 token 與啟動成本，步數只能靠 `batch` 減少一部分；它的速度改善目前只有廠商說法，沒有公開的正面比較。

### 問題二：穩定性（flaky）

先把兩件事分開：

- **agent 臨場探索式操作 UI**：agent 看畫面、決定下一步、遇到問題自己改。這裡的「不穩」是 agent 找不到元素、點錯、被彈窗擋住、讀到過期的畫面。
- **寫成可重跑的測試**：同一段程式每次跑都應該得到同樣的結果。這裡的「不穩」是 flaky test：同樣的程式碼，有時過有時不過。

瀏覽器測試不穩的常見根因，以及各工具處理了哪些：

| 根因                                | 可重跑測試的解法（Playwright／Vitest）                                                                                                                           | agent-browser                                                                      | UI SDK bridge                                     |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------- |
| 等待時機（元素還沒出現、還沒能點）  | 動作前自動檢查元素可見、穩定、能接收事件、enabled，等到通過或逾時 [P1]；web-first assertions 會重試到條件成立 [P1][P2]；Vitest 的 `expect.element` 也會重試 [V1] | 不自動等：點不到就失敗並說明原因，由 agent 重來；有明確的 `wait` [A1][A3]          | `act` 等 action 完成、檢查值有沒有變 [U6]         |
| 選擇器脆弱（CSS、XPath 隨結構改變） | 優先用使用者看得到的屬性：`getByRole`、`getByLabel` 等 [P2]                                                                                                      | ref 只在一次 snapshot 內有意義，節點換掉就要重新 snapshot [A2]；不適合寫死在測試裡 | 用標籤文字指定，對到多個就失敗並列出候選 [U4][U6] |
| 動畫                                | 「穩定」的定義是連續兩個 animation frame 的 bounding box 都一樣 [P1]；可以模擬 `prefers-reduced-motion` [P6]                                                     | 只處理捲動：等捲動停下，最多 3 秒 [A3]                                             | 不經過畫面，不受動畫影響                          |
| 網路                                | 可攔截、修改、mock 請求，或用 HAR 重播 [P7]                                                                                                                      | 有 `network route` 可攔截與 mock [A3]；`--observe` 的等待是盡力而為 [A3]           | 不處理                                            |
| 共享狀態（cookie、storage、資料）   | 每個測試一個乾淨的 browser context [P2][P3]                                                                                                                      | 設計上就是保留狀態的 session（cookie、storage、登入狀態可以存下來）[A1]            | 不處理                                            |
| 跨瀏覽器差異                        | 同一份測試跑 Chromium、Firefox、WebKit [P2]                                                                                                                      | Chrome 為主；Firefox 要另外裝 150 以上，透過 WebDriver BiDi [A6]                   | 不經過瀏覽器的輸入，測不到差異                    |
| 模型的不確定性（agent 驅動時才有）  | 沒有這個問題：測試是固定的程式                                                                                                                                   | 每次的決策可能不同                                                                 | 同左；benchmark 只跑了每組三次 [U5]               |

Playwright 的重試機制還會把「第一次失敗、重試後通過」的測試標成 flaky，方便找出來處理 [P4]。

**結論**：兩個工具都沒有解決回歸測試的 flaky，因為它們都不是用來寫回歸測試的。agent-browser 讓探索比較不容易失手：點擊被擋住會說明被誰擋住，ref 換了會失敗而不是點錯。UI SDK bridge 繞過畫面，自然沒有動畫或遮擋的問題，但也就測不到這些東西。要讓 UI 測試穩定，做法沒有變：用 Playwright 或 Vitest browser mode 寫測試，用 role-based locators、web-first assertions、每個測試獨立的狀態 [P1][P2][P3][V1]。agent 該做的是幫忙**寫**這些測試，而不是每次都由 agent **當**測試。

### 務實的結論

值得用的情境：

- **agent 改完 UI 之後的自我驗證與探索**：用 agent-browser 或 `playwright-cli` 這類 ref 加 accessibility tree 的工具，比每次寫一支 script、重開瀏覽器、讀截圖省 token，也比截圖加座標穩（推測）。
- **把探索變成測試**：`playwright-cli` 每個動作都印出對應的 Playwright 程式碼 [W3]；Playwright 也內建 planner、generator、healer 三個 agent，分別產生測試計畫、把計畫寫成測試、修復失敗的測試 [P8]。這條路的產出是一般的測試檔，之後重跑不需要模型。
- **自己的 app 要內建 AI 助理**，讓助理幫使用者操作畫面：這是 UI SDK bridge 原本的用途 [U3][U7]，而且頁面本來就打算用 UI SDK 寫。

不該期待它們解決的：

- 回歸測試的 flaky（等待、選擇器、隔離）：這是測試框架與測試寫法的問題。
- UI SDK bridge 拿來測「使用者操作是否正確」：它不送真正的指標和鍵盤事件 [U6]，也看不到非 UI SDK 的元件 [U4]。
- 模型推理本身的延遲：步數再少，每一步還是要等模型。

更好的組合：**agent 用 accessibility tree 探索 → 把要留下的流程固化成 Playwright／Vitest browser mode 測試 → CI 只跑測試，不跑 agent。** 探索工具用 agent-browser 或 `playwright-cli` 都可以；如果專案已經用 Playwright，`playwright-cli` 產生的程式碼可以直接沿用（推測）。

## 對 Kushi 的意義

Kushi 目前的做法（`docs/agents/testing.md`、`vite.config.ts`）：

- 瀏覽器測試用 Vitest browser mode 加 Playwright，在 headless Chromium 裡跑，CI 另有 Firefox job [K1][K2]。滑鼠透過 Playwright 的 `page.mouse` 送 trusted event；IME 組字用 CDP 的 `Input.imeSetComposition`／`Input.insertText`，只在 Chromium 跑 [K1]。真實輸入法的事件順序用錄製與重播 [K3]。
- 「交給人之前先自己驗證」：用 `pnpm dev` 加 `?fake-vault=ready` 等網址開出記憶體筆記庫，用 Playwright 截圖、自己看、修好再交；點擊、按鍵、選取、剪貼簿、組字也用 Playwright 實際操作一次；會重複的寫成瀏覽器測試，一次性的 script 放在 repo 外 [K1]。

### UI SDK：現在不適合

- Kushi 的依賴只有 React、TanStack Router 和字型，沒有任何 UI SDK 元件 [K4]，所以 bridge 的 snapshot 會是空的。要用它，得先把按鈕、對話框、選單換成 UI SDK 元件（Kushi 用 React 19，版本上相容 [K4][U1]）。
- 就算換了，最重要的編輯器也不會被涵蓋。可以把編輯器包成自訂 primitive、用 `agent` key 開放「插入文字」之類的動作 [U8]，但 `act` 是直接呼叫 API、不模擬鍵盤 [U6]，等於跳過 `beforeinput` 與組字的處理，而那正是 `docs/agents/editor-input.md` 要守住的路徑 [K3]。
- 如果哪天 Kushi 要內建 AI 助理幫使用者操作畫面，再回頭評估 UI SDK。到時候要考慮的是產品設計，不是測試。

### agent-browser（或 `playwright-cli`）：可以補充「自己先驗證」，不取代測試

可以補充的地方：

- **探索與截圖**：`agent-browser open "http://localhost:5173/?fake-vault=ready"`、`snapshot -i`、點選與截圖，取代「每次寫一支 Playwright script」。daemon 常駐，連續幾步不必重開瀏覽器 [A1]。深淺色用 `set media dark`／`set media light`，或啟動時加 `--color-scheme dark` [A3]。
- **用 dev 筆記庫做出衝突**：`agent-browser eval` 可以在頁面裡跑 JS [A1]，所以應該能像現在在 `page.evaluate` 裡一樣呼叫 `globalThis.kushiDevVault.writeOutside(…)`（推測，沒有實際跑過）。

contenteditable 與中文輸入法是弱點，查證結果如下：

- **編輯器在 accessibility tree 裡沒有 textbox 角色。** Kushi 的編輯器是一個設了 `contentEditable = "true"` 的元素，沒有另外設 `role` [K5]。Chromium 會把可編輯的根節點留在 accessibility tree 裡、標成可點擊 [C1]，但 `textbox` 角色只給 `<input>`、`<textarea>` 這類原生控制項 [C1]；Playwright 的角色計算也沒有把 contenteditable 對應成任何角色（`div` 沒有隱含角色）[W6]。所以在 snapshot 裡，編輯器很可能只是一個沒有名稱的 generic 節點（推測）。agent-browser 另外掃 DOM，會把有 `contenteditable` 的元素加上 ref 並標 `hint="contenteditable"` [A7]，所以至少找得到、點得到。
- **筆記內容會讓 snapshot 變大。** 每一行渲染成的段落、標題、清單都會出現在 accessibility tree 裡；一萬字的筆記，snapshot 可能比 UI 本身大得多（推測）。用 `-i` 只看互動元素、或 `-s` 限定範圍可以減輕 [A2]。
- **打字可以，組字不行。** agent-browser 有 `type`、`keyboard type`（送按鍵事件）和 `keyboard inserttext`（不送按鍵事件，直接插入文字）[A3]。它的文件、changelog 都沒有提到 IME 或組字（composition）的指令 [A3][A8]，所以模擬不出 `compositionstart`／`compositionend`。Kushi 已經在 Vitest 裡用 CDP 的 `Input.imeSetComposition` 測組字 [K1]，這部分不能交給 agent-browser。
- **跨瀏覽器**：agent-browser 預設是 Chrome；Firefox 要另外裝 150 以上的版本 [A6]。Kushi 的 Firefox 覆蓋繼續靠 CI 的 Firefox job [K1]。

建議（推測，供討論）：

1. 測試的主力不變：Vitest browser mode 加 Playwright，沿用現有的 `expect.element`、`getByRole` 與每個測試各自的 router、記憶體筆記庫 [K1][V1]。這些已經是 Playwright 官方建議的防 flaky 做法。
2. 「交給人之前先自己驗證」可以試用一個 ref 型的探索工具。因為 Kushi 已經用 Playwright，`playwright-cli` 可能比 agent-browser 更順：它印出的程式碼可以直接改寫成 Vitest browser mode 的測試（兩者 locator 的語法不完全一樣，要轉換）[W3]。要不要把它寫進 `docs/agents/testing.md`，可以先在一兩個 UI 改動上試，再決定。
3. 編輯器的輸入、選取、組字，一律寫成瀏覽器測試，不靠 agent 臨場操作來驗證。

## 沒能查證或只有廠商說法的主張

- UI SDK bridge「少 88% 工具呼叫、91–92% token、快 75–77%」：廠商說法，一個任務、每組三次，沒有獨立重現 [U3][U5]。
- agent-browser「snapshot 約 200–400 token，完整 DOM 約 3000–5000 token」：廠商說法，沒有量測方法 [A4]。
- agent-browser 比 Playwright MCP、Chrome DevTools MCP 快或省 token：沒有找到 Vercel 或 Microsoft、Google 的一手比較數據。
- Playwright MCP／`playwright-cli` 的動作底層是否用 locator 的 actionability 檢查：文件沒有直接寫，標為推測。
- Kushi 的編輯器在 snapshot 裡實際長什麼樣、agent-browser 的 `eval` 能不能操作 `kushiDevVault`：都沒有實際執行，標為推測。
- 「UI SDK」的發布日期：官方 changelog 寫 2026-11-12 [U2]；部分媒體寫 11-13 或 11-18，不是一手來源，不採用。

## 來源

UI SDK（`vercel-labs/ui`，commit `21c2516`，`@ui-sdk/core` 0.1.0-beta.25）：

- [U1] README — https://github.com/vercel-labs/ui/blob/21c25165af8272747d029c06a98a1269ea0db729/README.md
- [U2] 〈Introducing UI SDK〉，2026-11-12 — https://github.com/vercel-labs/ui/blob/21c25165af8272747d029c06a98a1269ea0db729/apps/docs/content/docs/core/changelog/introducing-ui-sdk.mdx#L1-L18
- [U3] 〈Built for Agents〉（含 Benchmark 一節）— https://github.com/vercel-labs/ui/blob/21c25165af8272747d029c06a98a1269ea0db729/apps/docs/content/docs/agents/index.mdx#L39 、L102–L161
- [U4] 〈Connect an Agent: Get Started〉— https://github.com/vercel-labs/ui/blob/21c25165af8272747d029c06a98a1269ea0db729/apps/docs/content/docs/agents/connect-an-agent/index.mdx#L187-L251
- [U5] Agent benchmark README（2026-11-24 的結果、任務、公平性說明）— https://github.com/vercel-labs/ui/blob/21c25165af8272747d029c06a98a1269ea0db729/benchmarks/agent/README.md#L22-L105
- [U6] 〈Connect an Agent: Reference〉（`press` 的等待、其他動作不模擬輸入、名稱對到多個元件、失敗不回復）— https://github.com/vercel-labs/ui/blob/21c25165af8272747d029c06a98a1269ea0db729/apps/docs/content/docs/agents/connect-an-agent/reference.mdx#L161 、L177、L199、L259
- [U7] 〈WebMCP〉— https://github.com/vercel-labs/ui/blob/21c25165af8272747d029c06a98a1269ea0db729/apps/docs/content/docs/agents/connect-an-agent/webmcp.mdx
- [U8] 〈The Agent Key〉— https://github.com/vercel-labs/ui/blob/21c25165af8272747d029c06a98a1269ea0db729/apps/docs/content/docs/agents/connect-an-agent/your-components.mdx#L6-L10
- [U9] 〈Testing〉（`@ui-sdk/core/testing`）— https://github.com/vercel-labs/ui/blob/21c25165af8272747d029c06a98a1269ea0db729/apps/docs/content/docs/core/testing.mdx#L8-L30 、L109

agent-browser（`vercel-labs/agent-browser`，commit `d0f0613`，0.45.1）：

- [A1] README（運作方式、指令總表、點擊被擋住時失敗）— https://github.com/vercel-labs/agent-browser/blob/d0f06133e8e30f699c6ac7d435e4dd04c899beea/README.md#L13-L102
- [A2] 〈Snapshots〉（輸出格式、選項、ref 生命週期、annotated screenshot）— https://github.com/vercel-labs/agent-browser/blob/d0f06133e8e30f699c6ac7d435e4dd04c899beea/docs/content/docs/snapshots.mdx#L1-L125
- [A3] 〈Commands〉（`type`／`keyboard inserttext`、點擊與捲動的等待、`wait`、`set media`、`network route`、delta snapshot、`--observe`、`batch`）— https://github.com/vercel-labs/agent-browser/blob/d0f06133e8e30f699c6ac7d435e4dd04c899beea/docs/content/docs/commands.mdx#L21-L25 、L87–L99、L181–L201、L260–L270、L301–L303、L408–L430、L814–L831
- [A4] 文件首頁（「~200-400 tokens vs ~3000-5000 for full DOM」）— https://github.com/vercel-labs/agent-browser/blob/d0f06133e8e30f699c6ac7d435e4dd04c899beea/docs/content/docs/index.mdx#L19 、L52
- [A5] daemon benchmark README — https://github.com/vercel-labs/agent-browser/blob/d0f06133e8e30f699c6ac7d435e4dd04c899beea/benchmarks/README.md
- [A6] 〈Firefox〉engine — https://github.com/vercel-labs/agent-browser/blob/d0f06133e8e30f699c6ac7d435e4dd04c899beea/docs/content/docs/engines/firefox.mdx
- [A7] snapshot 原始碼（`Accessibility.getFullAXTree`；掃出 contenteditable 等元素並加 ref）— https://github.com/vercel-labs/agent-browser/blob/d0f06133e8e30f699c6ac7d435e4dd04c899beea/cli/src/native/snapshot.rs#L1051-L1053 、L1941–L1966、L1995–L2005
- [A8] CHANGELOG（`screenshot --if-changed` 等）— https://github.com/vercel-labs/agent-browser/blob/d0f06133e8e30f699c6ac7d435e4dd04c899beea/CHANGELOG.md#L546

其他 Vercel 產品：

- [S1] AI SDK UI 概覽（`vercel/ai`）— https://github.com/vercel/ai/blob/a3cec8f379e8f74ef80a609957276250027aad11/content/docs/04-ai-sdk-ui/01-overview.mdx
- [S2] json-render README — https://github.com/vercel-labs/json-render/blob/bcf640a72b9bec62d43d340de8c38b4c1dddcb3e/README.md
- [S3] v0 SDK README（v0.app 擋了自動抓取，改讀 GitHub）— https://github.com/vercel/v0-sdk/blob/46f1411f7dc9565fb0155e5225a219ddc4aa5882/README.md
- [S4] Vercel MCP 文件（2026-12-15 讀取，頁面標示最後更新 2026-09-15）— https://vercel.com/docs/agent-resources/vercel-mcp
- [S5] vercel-labs 的 repo 清單（依建立時間排序，2026-12-15 讀取）— https://github.com/orgs/vercel-labs/repositories?type=all&sort=created

Playwright 與 Vitest：

- [P1] Playwright 〈Auto-waiting〉（actionability 檢查、Stable 的定義、auto-retrying assertions）— https://github.com/microsoft/playwright/blob/126d29c8ea93cd0771269d326f54238ba9858e87/docs/src/actionability.md#L8-L52 、L91–L93
- [P2] Playwright 〈Best Practices〉（測試隔離、locators、user-facing attributes、web-first assertions、跨瀏覽器）— https://github.com/microsoft/playwright/blob/126d29c8ea93cd0771269d326f54238ba9858e87/docs/src/best-practices-js.md#L16-L18 、L64–L105、L162–L183、L376
- [P3] Playwright 〈Isolation〉— https://github.com/microsoft/playwright/blob/126d29c8ea93cd0771269d326f54238ba9858e87/docs/src/browser-contexts.md#L8
- [P4] Playwright 〈Retries〉— https://github.com/microsoft/playwright/blob/126d29c8ea93cd0771269d326f54238ba9858e87/docs/src/test-retries-js.md#L83
- [P5] Playwright 〈Snapshot testing〉（`toMatchAriaSnapshot`）— https://github.com/microsoft/playwright/blob/126d29c8ea93cd0771269d326f54238ba9858e87/docs/src/aria-snapshots.md#L9
- [P6] Playwright test options（`reducedMotion`）— https://github.com/microsoft/playwright/blob/126d29c8ea93cd0771269d326f54238ba9858e87/docs/src/test-use-options-js.md#L73
- [P7] Playwright 〈Mock APIs〉— https://github.com/microsoft/playwright/blob/126d29c8ea93cd0771269d326f54238ba9858e87/docs/src/mock.md#L7-L9
- [P8] Playwright 〈Test Agents〉（planner、generator、healer）— https://github.com/microsoft/playwright/blob/126d29c8ea93cd0771269d326f54238ba9858e87/docs/src/test-agents-js.md#L13-L21
- [V1] Vitest 〈Browser assertions〉（`expect.element` 的重試）— https://github.com/vitest-dev/vitest/blob/25fee541c9b98a55f5ec622862b87641b4e40d30/docs/api/browser/assertions.md#L18-L58

其他 agent 用的瀏覽器工具與規格：

- [W1] Playwright MCP README（accessibility snapshot、跟 CLI 的取捨）— https://github.com/microsoft/playwright-mcp/blob/6d2551e5868811e31f022f841de0edd282483dd2/README.md#L5-L17
- [W2] `playwright-cli` README — https://github.com/microsoft/playwright-cli/blob/d959ce0253a77c2d3762a7d723991c27b42911b4/README.md#L5-L15 、L152–L174、L343
- [W3] `playwright-cli` skill 的 test generation 說明（每個動作印出 Playwright 程式碼）— https://github.com/microsoft/playwright-cli/blob/d959ce0253a77c2d3762a7d723991c27b42911b4/skills/playwright-cli/references/test-generation.md#L1-L40
- [W4] Chrome DevTools MCP README — https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/111def7863257b7a41e67f84f6a59dbb005f639a/README.md
- [W5] Chrome DevTools MCP tool reference（`click` 的 `uid`、`wait_for`）— https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/111def7863257b7a41e67f84f6a59dbb005f639a/docs/tool-reference.md#L89-L100 、L275–L284
- [W6] Playwright 的角色計算（`div` 沒有隱含角色；contenteditable 只影響 readonly 判斷）— https://github.com/microsoft/playwright/blob/126d29c8ea93cd0771269d326f54238ba9858e87/packages/injected/src/roleUtils.ts#L89-L100 、L242–L243、L1179
- [C1] Chromium `ax_node_object.cc`（可編輯的根節點一律留在 tree 裡、`textarea` 對應 TextField、contenteditable 視為可點擊）— https://github.com/chromium/chromium/blob/ba714251cfd261f6fb5c89bc1daa2b029642e007/third_party/blink/renderer/modules/accessibility/ax_node_object.cc#L1133 、L2702、L3345

Kushi：

- [K1] `docs/agents/testing.md`（瀏覽器測試、只能在 Chromium 跑的測試、交給人之前先自己驗證）
- [K2] `vite.config.ts`（browser project、`KUSHI_TEST_BROWSER`）
- [K3] `docs/agents/editor-input.md`（輸入模型、錄製與重播）
- [K4] `package.json`（dependencies）
- [K5] `src/editor/view/editor.ts` 第 120 行（`element.contentEditable = "true"`）
