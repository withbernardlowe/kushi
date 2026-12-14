# Kushi

Kushi 是一個人用的知識整理系統，最終把筆記、任務、行事曆與發布放在同一個地方。目前只收第一個里程碑（M1）會用到的詞，之後的功能做到時再加。

## 筆記庫

**筆記 / Note**:
筆記庫裡的一個 Markdown 檔案，是 Kushi 最基本的知識單位。
_Avoid_: 頁面、文件、Page

**筆記庫 / Vault**:
裝著所有筆記的一個目錄，裡面的檔案是唯一的真實來源；和 Obsidian 的筆記庫是同一個東西，可以同時用兩邊打開。
_Avoid_: 資料庫、Workspace、Library

**目錄 / Folder**:
筆記庫裡的一層資料夾，只是筆記存放的位置，不代表分類。
_Avoid_: 集合、Collection、分類

**筆記路徑 / Note Path**:
從筆記庫根目錄算起、包含副檔名、用 `/` 分隔的相對路徑，例如 `日記/2026-12-10.md`。它表示筆記現在放在哪裡，搬移或改名之後就會不同。
_Avoid_: 檔名、URL、slug

**筆記 ID / Note ID**:
寫在筆記本身的固定識別碼，筆記搬移、改名之後都不變，不管是在 Kushi 裡面還是外面搬的。不是每篇筆記都有，只有需要被穩定地參照時才會發。
_Avoid_: UUID、slug、永久連結

**目錄樹 / File Tree**:
側欄裡列出筆記庫中目錄與檔案的樹。筆記點了就打開；其他檔案只列出來，還不能打開。
_Avoid_: 檔案目錄、檔案總管、File Explorer

**衝突副本 / Conflict Copy**:
一篇筆記同時在 Kushi 裡和 Kushi 外面被改過時，Kushi 把自己這邊的版本另存成的筆記，檔名在原本的名稱後面加上「（Kushi 衝突 日期 時間）」。原本的筆記保留外面的版本，兩邊的修改都不會遺失，由使用者自己合併。
_Avoid_: 衝突檔、備份、Conflicted copy

**本機模式 / Local Mode**:
把電腦上的一個目錄直接當成筆記庫打開。

**遠端模式 / Remote Mode**:
透過轉接器讀寫放在網路服務上的筆記庫，不必另外用同步工具。本機鏡像全部筆記的文字，其他檔案只存清單、用到才下載；離線時也能編輯與改名，恢復連線後再把變更同步回去。
_Avoid_: 雲端模式、同步模式

**轉接器 / Adapter**:
讓 Kushi 讀寫某一種儲存位置的元件。本機目錄是第一個，wspc drive 是第一個遠端的。
_Avoid_: 同步服務、Connector、Plugin

## 寫作畫面

**側欄 / Sidebar**:
寫作畫面左邊可以開關的固定一欄，不疊在文字上。現在只放目錄樹，之後也放專案與任務。
_Avoid_: 側邊欄、抽屜、Drawer

**即時渲染 / Live Rendering**:
編輯時就看到排版後的樣子，移動游標時版面的跳動減到最少；Markdown 符號要不要顯示、怎麼顯示，依情況決定。
_Avoid_: 即時預覽、Live Preview（Obsidian 的做法，游標一進入符號就展開，版面會跳）

**段落 / Paragraph**:
筆記裡用空行隔開的一段文字。按兩次 Enter 開始新的段落；段落之間在畫面上留出段距，空行本身不會被畫成一整行的空白。
_Avoid_: 區塊、Block

**斷行 / Line Break**:
同一個段落裡的換行，按一次 Enter 產生。畫面上照樣換到下一行，但仍屬於同一個段落，前後不加段距。和 Markdown 的嚴格規則不同，Kushi 不把斷行合併成空格。
_Avoid_: 軟換行、Soft break、硬換行

**符號 / Mark**:
讓一段文字成為某種格式的 Markdown 字元，例如 `**`、`#`、`-`、`>`、`---`。即時渲染時預設以淡色一直顯示，不隱藏。
_Avoid_: 語法、標記符號、Syntax

**沉浸 / Immersion**:
寫作時忘了自己在用工具、眼前只剩正在成形的句子的狀態。收起側欄後開始打字就進入沉浸，介面淡出，只剩文字欄。
_Avoid_: 專注模式、Zen mode、Focus mode

**焦點淡化 / Focus Dimming**:
寫作畫面的選項：游標所在的句子或段落維持原色，其他文字調淡但仍讀得到。
_Avoid_: Focus Mode、專注模式

**打字機捲動 / Typewriter Scrolling**:
寫作畫面的選項：輸入時讓游標所在的行停在可見區域中央。和焦點淡化是兩個獨立的開關。
_Avoid_: 打字機模式、Typewriter Mode

**連結建議 / Link Suggestions**:
輸入 `[[` 或 `![[` 之後，浮在游標下方、列出筆記庫裡名稱相符的檔案的清單，選一個就把內部連結或嵌入補齊。
_Avoid_: 自動完成、Autocomplete、Autosuggest

**快速切換 / Quick Switcher**:
按命令鍵+O 叫出的搜尋框，打筆記名稱就找到並打開那篇筆記。比對與排序的規則和連結建議相同，只列筆記。
_Avoid_: 快速開啟、Quick Open

**復原 / Undo**:
把筆記退回上一個復原步驟之前的樣子，游標也回到當時的位置。
_Avoid_: 上一步、還原、撤銷

**重做 / Redo**:
把剛被復原的復原步驟再做一次。
_Avoid_: 取消復原、再做一次

**復原步驟 / Undo Step**:
一次復原會退回的一組變更，例如一口氣打完的一句話，而不是其中的每個字。
_Avoid_: 歷史紀錄、History entry

**命令 / Command**:
Kushi 能執行、有固定名稱的一個動作，例如開合側欄、復原。快速鍵觸發的是命令，之後的命令面板列出的也是命令。
_Avoid_: 動作、Action

**快速鍵 / Keyboard Shortcut**:
不用滑鼠、按一組按鍵就執行一個命令的方式，例如用命令鍵加 Z 復原。方向鍵、Enter、Esc 這類在清單或文字裡移動、確認的鍵不算快速鍵。
_Avoid_: 熱鍵、Hotkey、Keybinding

**命令鍵 / Command Key**:
快速鍵裡的主要修飾鍵：在 Apple 平台是 ⌘，在其他平台是 Ctrl。
_Avoid_: Mod、Primary key、Meta key

## 筆記的格式

**外部連結 / Link**:
指向筆記庫以外的網址，寫成 `[文字](網址)`，或直接寫出網址。
_Avoid_: 超連結、URL、Hyperlink

**內部連結 / Internal Link**:
用 `[[ ]]` 指向筆記庫裡另一個檔案的連結，通常是一篇筆記，也可以是圖片或其他檔案，例如 `[[aaa.jpeg]]`。指向筆記時不寫 `.md`，指向其他檔案時寫出副檔名。
_Avoid_: Wikilink、雙向連結、反向連結（那是另一件事）

**嵌入 / Embed**:
用 `![[ ]]` 或 `![文字](位置)` 把另一個檔案直接顯示在筆記裡，可以是筆記庫裡的檔案，也可以是網路上的。M1 只有圖片。
_Avoid_: 附件、Transclusion

**清單 / List**:
以 `-`、`*`、`+` 或 `1.` 開頭的連續幾行，可以一層層縮排。
_Avoid_: 列表、條列、Bullet

**任務行 / Task**:
以 `- [ ]` 或 `- [x]` 開頭的清單項目，畫面上顯示成可以勾選的方框。
_Avoid_: 待辦、Todo、Checkbox

**引用 / Quote**:
以 `>` 開頭的行，用來放引述別人的文字。
_Avoid_: 引言、Blockquote

**程式碼區塊 / Code Block**:
夾在兩行 ` ``` ` 之間、照原樣顯示的多行文字。
_Avoid_: Code fence、程式碼片段

**屬性區 / Frontmatter**:
筆記最開頭夾在兩行 `---` 之間的 YAML，記錄這篇筆記的屬性。
_Avoid_: Metadata、YAML header

**分隔線 / Divider**:
獨占一行的 `---`，把筆記分成前後兩部分。
_Avoid_: 水平線、Horizontal rule、hr
