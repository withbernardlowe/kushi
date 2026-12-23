# 快速鍵

新增或修改快速鍵（Keyboard Shortcut）之前先讀這份文件：怎麼挑鍵、哪些鍵不能用、怎麼判斷按鍵，以及目前所有的快速鍵。用詞見 `GLOSSARY.md` 的「快速鍵」與「命令鍵」。

## 用詞

- **快速鍵**：不說「熱鍵」、Hotkey、Keybinding。
- **命令鍵（Command Key）**：Apple 平台是 ⌘，其他平台是 Ctrl。下文的「命令鍵+P」在 macOS 是 ⌘P，在 Windows 是 Ctrl+P。不說 Mod。

## 範圍

- 每個快速鍵都要在一般的瀏覽器分頁裡能用，不能只在安裝成 PWA 的獨立視窗裡成立。獨立視窗會多放出幾個鍵給網頁（例如命令鍵+T），但這些鍵不用。
- 逐一檢查衝突的平台：macOS 和 Windows 上的 Chromium。Linux 跟 Windows 一樣。
- Firefox 和 Safari 上已知的衝突記在下方，但不擋。iPad 接實體鍵盤的情況做手機版時再補。

## 挑鍵的順序

1. **Obsidian 有的功能，沿用 Obsidian 的預設鍵**，例如命令鍵+P 開命令面板、命令鍵+O 快速切換。
2. Obsidian 的預設鍵撞到下方「不能用的鍵」時，另外挑一個，並在一覽表的「Obsidian」欄記下原本的鍵。例如 Obsidian 的命令鍵+N 新筆記在瀏覽器裡攔不到。
3. Obsidian 沒有的功能，參考 VS Code 這類編輯器的慣例。
4. 都沒有慣例，才自己定。

## 不能用的鍵

這裡的三級清單以 `packages/core/src/core/keyboard/blocked-keys.ts` 為準，測試用的是那份；改一邊就要同步改另一邊。

### 第一級：瀏覽器保留

在這些鍵上呼叫 `preventDefault()` 也沒有用，瀏覽器照樣執行自己的動作：

- 命令鍵+N、命令鍵+T、命令鍵+W
- 命令鍵+Shift+N、命令鍵+Shift+T、命令鍵+Shift+W
- Ctrl+Tab、Ctrl+Shift+Tab、Ctrl+PageUp、Ctrl+PageDown
- macOS 的 ⌘Q

### 第二級：作業系統攔走

網頁根本收不到這些鍵：

- **macOS**：
  - ⌘Space（Spotlight）、⌘Tab、⌘`、⌘H、⌘M
  - ⌘⇧3、⌘⇧4、⌘⇧5（截圖）
  - Ctrl+方向鍵（Mission Control）
  - **Ctrl+Space（切換輸入法）**
  - ⌘⇧/（說明選單搜尋）
- **Windows**：
  - 所有 Win 鍵組合、Alt+Tab、Alt+F4、Ctrl+Alt+Delete
  - **輸入法相關：Ctrl+Space、Ctrl+Shift、Alt+Shift，單按 Shift（切換中英），Shift+Space（切換全形／半形）**

輸入法相關的鍵對中文使用者最要緊，一個都不能碰。

### 第三級：常駐工具和擴充功能

這些工具會比網頁先拿到按鍵。它們不可能全部列完，所以只列已知的；每踩到一個就補進來：

| 工具      | 鍵                 | 用途     |
| --------- | ------------------ | -------- |
| 1Password | 命令鍵+\           | 填入     |
| 1Password | 命令鍵+Shift+Space | 快速存取 |
| Bitwarden | Ctrl+Shift+L       | 自動填入 |

## 少用的鍵

這些鍵攔得到，但攔下來使用者就失去了習慣的功能。要有理由才用，例如 Obsidian 也用同一個鍵：

- **基本編輯鍵**：命令鍵加 A、C、V、X、Z、Y。這些保持原本的意思，不拿來做別的事。
- **瀏覽器功能**：
  - 命令鍵+F（尋找）、命令鍵+L（網址列）、命令鍵+R 和 F5（重新整理）
  - 命令鍵+D（加書籤）、命令鍵+H（歷史紀錄）、命令鍵+J（下載）
  - 命令鍵+1～9（切換分頁）
  - F11、F12、命令鍵+Shift+I（DevTools）
- **值得攔的**：命令鍵+S、命令鍵+P、命令鍵+K、命令鍵+/。另存網頁、列印這些原本的功能，對筆記 app 沒有用處。攔了命令鍵+P，就要在選單裡留一個「列印」：命令鍵+P 已經是命令面板，「列印…」是命令面板裡的命令。

## 修飾鍵與按鍵判斷

- **主要組合**是「命令鍵+字母」和「命令鍵+Shift+字母」。
- **不用 Ctrl+Alt+字母**：歐洲鍵盤配置的 AltGr 就是 Ctrl+Alt，會吃掉使用者要打的字元。
- **macOS 不用 Option+字母**：Option 是用來打特殊字元的，例如 Option+E 是重音符號。
- **macOS 不用 Ctrl+字母**：文字欄位裡的 Ctrl+P、N、A、E、K 是 Emacs 風格的游標和刪除鍵。
- **判斷命令鍵**時要排除另一個鍵：macOS 是「有 `metaKey`、沒有 `ctrlKey`」，其他平台是「有 `ctrlKey`、沒有 `metaKey`」。
- **字母看 `event.key`**，不分大小寫，這樣 Dvorak 這類配置的使用者按的就是鍵帽上的字母。
- **標點和符號看 `event.code`**：它們的 `key` 會隨鍵盤配置和 Shift 改變，例如 Shift+\ 的 `key` 是 `|`。
- **組字中不觸發**：`event.isComposing` 或 `keyCode === 229` 時直接跳過，見 [editor-input.md](agents/editor-input.md)。
- **只在真的處理了才呼叫 `preventDefault()`**，沒有對應動作的組合一律放行。

## 作用範圍與單鍵

快速鍵的作用範圍分三層，範圍小的優先：

1. **全域**：焦點在哪裡都有效，例如開合側欄。
2. **編輯器**：焦點在筆記文字裡才有效，例如復原。
3. **元件**：焦點在目錄樹、選單、對話框這類元件裡才有效，例如目錄樹的 F2。

規則：

- 焦點在文字輸入框時（例如改名框），只放行全域快速鍵。
- 全域和編輯器層的快速鍵一定要有命令鍵。
- 不加修飾鍵的單鍵只能用在元件層，而且焦點不能在文字輸入裡。
- 方向鍵、Home、End、Tab、Enter、Escape 照元件各自的 ARIA 模式或文字編輯的慣例運作，不另外定義。它們是導覽與編輯鍵，不是登記的快速鍵，所以不受「一定要有命令鍵」的限制，例如編輯器裡的 Tab 縮排、Home 到行首。

## 顯示

- 選單項目和按鈕的 tooltip 都要標出快速鍵。
- macOS 用符號，依 ⌃⌥⇧⌘ 的順序寫，例如 ⌘⇧\。
- 其他系統用文字加「+」，例如 Ctrl+Shift+\。
- 快速鍵清單用命令鍵+/ 打開（/ 和 ? 是同一顆鍵）。清單畫面還沒做。

## 集中登記與自訂

- 所有命令（Command）登記在命令登記表 `packages/core/src/core/keyboard/commands.ts`，每個都有固定的命令名稱（例如 `toggleSidebar`）、顯示名稱，快速鍵可有可無。命令面板和快速鍵都從這裡讀。程式裡判斷快速鍵一律透過登記表（`editor/view` 的 `isShortcut`），不自己比對按鍵。
- 命令做什麼、現在能不能用，由 app 決定：`app/shell/commands.ts` 的 `CommandActions` 給每個命令一個動作，沒給的就是現在不能用，命令面板不列，全域快速鍵也不攔。選單（筆記庫選單、頂列 ⋯）的項目也是命令：`app/shell/menu-button.tsx` 的 `MenuButton` 照給它的命令名稱列出有動作的那些，名稱和快速鍵都從登記表讀，所以選單和命令面板的條件一樣。
- 只登記命令。導覽與編輯鍵（見上方「作用範圍與單鍵」）留在各元件裡。
- 之後會開放使用者自訂快速鍵，命令名稱就是自訂時對應的鍵值，所以一旦定了就不要改名。現在還不做自訂。
- `packages/core/src/core/keyboard/problems.test.ts` 檢查登記表：每個鍵都不在三級「不能用的鍵」裡；同一範圍內不互撞，全域的鍵也不能和任何範圍的鍵相同；全域與編輯器的快速鍵一定要有命令鍵。新增的快速鍵有問題時，測試會失敗並說明是哪個命令、哪組鍵、為什麼。「少用的鍵」不在檢查範圍內，挑鍵時自己判斷。

## 一覽表

新增、修改快速鍵時同步更新這兩張表。

### 命令

登記在 `packages/core/src/core/keyboard/commands.ts` 的命令中，有快速鍵的，以及挑過鍵但決定不設的。

| 命令         | 命令名稱         | macOS | 其他系統             | 範圍   | Obsidian | 備註                                                                                    |
| ------------ | ---------------- | ----- | -------------------- | ------ | -------- | --------------------------------------------------------------------------------------- |
| 開合側欄     | `toggleSidebar`  | ⌘⇧\   | Ctrl+Shift+\         | 全域   | 無預設鍵 | 命令鍵+\ 是 1Password 的填入鍵；手機版面沒有側欄，這個命令不在                          |
| 快速切換     | `quickSwitcher`  | ⌘O    | Ctrl+O               | 全域   | 同       | 取代瀏覽器的「開啟檔案」                                                                |
| 命令面板     | `commandPalette` | ⌘P    | Ctrl+P               | 全域   | 同       | 取代瀏覽器的列印；列印改從 ⋯ 或命令面板的「列印…」                                      |
| 新增筆記     | `newNote`        | 無    | 無                   |        | 命令鍵+N | 瀏覽器保留了命令鍵+N；從側欄底部的「＋ 新增筆記」、手機版面右下角的「＋」或命令面板執行 |
| 新增任務     | `newTask`        | ⌘⇧K   | Ctrl+Shift+K         | 全域   | 無預設鍵 | 叫出快速新增。Edge 用它複製分頁，Firefox 用它開網頁主控台，見最下面                     |
| 任務         | `tasks`          | 無    | 無                   |        | 無預設鍵 | 打開任務頁；從側欄的「任務」或命令面板執行                                              |
| 深色         | `toggleTheme`    | 無    | 無                   |        | 無預設鍵 | 切換深淺色；從筆記庫選單或命令面板執行                                                  |
| 版本         | `version`        | 無    | 無                   |        | 無預設鍵 | 看目前版本與更新；從筆記庫選單或命令面板執行                                            |
| 快速鍵清單   | `showShortcuts`  | ⌘/    | Ctrl+/               | 全域   | 無預設鍵 | 保留，還沒做                                                                            |
| 復原         | `undo`           | ⌘Z    | Ctrl+Z               | 編輯器 | 同       |                                                                                         |
| 重做         | `redo`           | ⌘⇧Z   | Ctrl+Shift+Z、Ctrl+Y | 編輯器 | 同       |                                                                                         |
| 全選         | `selectAll`      | ⌘A    | Ctrl+A               | 編輯器 | 同       |                                                                                         |
| 目錄樹：改名 | `renameEntry`    | F2    | F2                   | 目錄樹 |          | 不能改名時（例如離線）不改名，通知原因，例如「離線時無法改名。」                        |
| 目錄樹：刪除 | `deleteEntry`    | ⌘⌫    | Delete               | 目錄樹 |          | 檔案和目錄都可以，先跳確認對話框                                                        |

### 導覽與編輯鍵

不登記，照元件各自的 ARIA 模式或文字編輯的慣例運作。

| 用途                           | macOS                         | 其他系統       | 在哪裡 | Obsidian | 備註                    |
| ------------------------------ | ----------------------------- | -------------- | ------ | -------- | ----------------------- |
| 縮排、凸排清單項目             | Tab、⇧Tab                     | Tab、Shift+Tab | 編輯器 | 同       | 只在清單裡              |
| 到行首                         | ⌘←、Home                      | Home           | 編輯器 | 同       |                         |
| 從正文第一行到筆記名稱         | ↑                             | 同左           | 編輯器 | 同       | 游標在第一行            |
| 連結建議：選擇、插入、關閉     | ↑↓、Enter 或 Tab、Esc         | 同左           | 元件   | 同       |                         |
| 筆記清單：移動、打開           | ↑↓、Home、End、Enter          | 同左           | 元件   |          | 只佔一個 Tab 停留點     |
| 篩選鈕：移動、選取             | ←→、Home、End、Enter 或空白鍵 | 同左           | 元件   |          | 兩排各佔一個 Tab 停留點 |
| 側欄的線：調整寬度、最窄、最寬 | ←→、Home、End                 | 同左           | 元件   |          | 每次 16px               |
| 目錄樹：移動、展開、收合、打開 | ↑↓←→、Home、End、Enter        | 同左           | 元件   |          | ARIA tree 模式          |
| 選單：移動                     | ↑↓、Home、End                 | 同左           | 元件   |          |                         |
| 目錄的下拉：退回上一層         | ←                             | 同左           | 元件   |          | 往下鑽之後才有作用      |
| 改名框：確認、取消             | Enter、Esc                    | 同左           | 元件   |          |                         |
| 筆記名稱：改名、取消、到正文   | Enter、Esc、↓                 | 同左           | 元件   |          |                         |
| 刪除對話框：取消               | Esc                           | 同左           | 元件   |          | 焦點先在「取消」        |
| 搬移對話框：選擇、確認         | ↑↓、Enter                     | 同左           | 元件   |          |                         |
| 快速切換：選擇、打開、關閉     | ↑↓、Enter、Esc                | 同左           | 元件   | 同       |                         |
| 快速新增：新增、關閉           | Enter、Esc                    | 同左           | 元件   |          | 先關日期欄位            |
| 命令面板：選擇、執行、關閉     | ↑↓、Enter、Esc                | 同左           | 元件   | 同       |                         |

## 其他瀏覽器的已知衝突

- **Firefox**（Windows、Linux）：Ctrl+Shift+K 是[網頁主控台](https://firefox-source-docs.mozilla.org/devtools-user/web_console/)，會撞到新增任務。macOS 上主控台是 ⌘⌥K，沒有衝突。改從命令面板的「新增任務」打開。
- **Safari**：⌘⇧\ 是「顯示所有分頁」，會撞到開合側欄。

### Edge 的 Ctrl+Shift+K

Edge 用 Ctrl+Shift+K [複製分頁](https://learn.microsoft.com/en-us/deployedge/edge-learnmore-configurable-edge-commands)。查到的資料都指出網頁攔得到它，所以不列在「不能用的鍵」：

- Chromium 只有少數命令不讓網頁先處理（`chrome/browser/ui/accelerator_table.cc` 的 `kReservedCommandIds`：開新分頁、關分頁、開新視窗等），複製分頁不在裡面。Edge 自己的程式碼沒有公開，這一點只能算推論。
- GitHub 的命令面板用過同一個鍵，Edge 的使用者[回報](https://github.com/orgs/community/discussions/7904)在 GitHub 的頁面上按下去就不再複製分頁。

代價是 Kushi 開著時，在 Edge 不能用這個鍵複製分頁。
