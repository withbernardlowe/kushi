# 編輯器的輸入與中文輸入法

Kushi 的編輯器是自己寫的（[ADR 0002](../adr/0002-write-our-own-editor.md)），注音這類需要組字的中文輸入法是主要的使用情境，不是例外。動到 `editor/view/` 的輸入處理，或修輸入法相關的 bug 之前，先讀完這份文件。

## 輸入模型

- 文件模型是唯一的真實來源，DOM 只是它的呈現。
- 輸入用 contenteditable 加上 `beforeinput`：平常由編輯器攔下 `beforeinput`，自己更新模型，再重新渲染。
- **組字期間**（`compositionstart` 到 `compositionend`），瀏覽器自己改 DOM，編輯器不重新渲染正在組字的那一段。等 `compositionend` 時，再從 DOM 讀回組好的文字，套用到模型上。Chrome 在組字期間的 `beforeinput` 無法取消，硬攔會讓候選字壞掉。
- 輸入層獨立成一層，把瀏覽器事件轉成編輯指令。之後在 Chromium 上可以換成 EditContext API，其他層不受影響。

## 組字中的規則

- 組字中按 Enter 只是選字，不換行，也不觸發任何自動功能。判斷「正在組字」要同時看 `event.isComposing` 和 `keyCode === 229`，因為 Safari 的 `compositionend` 會比對應的 `keydown` 先到。
- 組字中的文字不觸發 Markdown 的即時轉換，例如清單符號、標題。轉換等組字結束、文字確定後再判斷。

## 錄製與重播

CDP 的 `Input.imeSetComposition` 只能模擬一般的組字，模擬不出各平台輸入法真實的事件順序。所以用兩種方法測試：

1. **錄製與重播**：在 dev 環境的事件錄製頁上，用真實的輸入法打字，把完整的事件序列（`keydown`、`beforeinput`、`composition*`、`input`）存成 fixture，再在瀏覽器測試裡重播。
2. **人工檢查清單**：重播也驗證不了的部分（例如候選視窗的位置），每個里程碑結束前親手跑一次。

CDP 只有 Chromium 有，所以用它模擬組字的測試只在 Chromium 跑（見 [testing.md](testing.md)），Firefox 上的組字靠人工檢查。

### 要錄的組合

輸入事件的差異主要來自瀏覽器引擎和平台（桌面鍵盤或手機虛擬鍵盤）。下面每個組合各代表一類：

| 組合                     | 代表的類型                               | 什麼時候錄 |
| ------------------------ | ---------------------------------------- | ---------- |
| Windows Chrome + 新酷音  | Windows 桌面、Blink                      | M1         |
| macOS Chrome + 原生注音  | macOS 桌面、Blink                        | M1         |
| Pixel 預設鍵盤（Gboard） | Android 虛擬鍵盤，連英文單字也會進入組字 | M2 開始時  |
| iPhone 原生注音          | iOS、WebKit                              | M2 開始時  |

Windows 微軟注音和 macOS 小麥輸入法只放進人工檢查清單，不錄。

### 每個組合先錄這些情境

- 打一段詞
- 用 Enter 選字
- 在列首，以及 `#`、`-` 後面組字
- 組字中按退格
- 組字到一半按 Esc 取消
- 連結建議開著時（打了 `[[` 之後）組字：用方向鍵與 Enter 選字、送出、按 Esc 取消。連結建議在組字中不變，送出後才依新字篩選，取消後回到組字前的樣子

之後每修一個輸入法的 bug，就把重現它的事件序列錄成新的 fixture，當作回歸測試。
