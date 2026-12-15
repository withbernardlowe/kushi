# 用真實輸入操作編輯器、用語意快照觀察

Kushi 預計大部分由 agent 開發，agent 交給人之前要自己驗證編輯器的行為，測試也要驗證同樣的事。兩者都分成「操作」與「觀察」兩半，這裡分開決定：

- **操作走真實的輸入路徑**：用 Playwright 送鍵盤與滑鼠事件，用 CDP 的 `Input.imeSetComposition` 送組字（Composition）。不提供讓 agent 或測試直接呼叫 `applyEditIntent`、把編輯意圖（`EditIntent`）套到模型上的捷徑。
- **觀察用語意快照（snapshot）**：從 DOM 讀出畫面實際顯示的東西，整理成結構化的資料（每一行的原文、種類、是否顯示原文、行內 span、選取範圍、是否在組字、連結建議的狀態），再搭配一致性檢查（consistency check）比對它和模型應該渲染出的樣子，以及一個明確的 `settled()` 訊號，表示編輯器處理完了。

這個做法來自研究 Vercel 的 UI SDK（[研究筆記](../research/2026-12-agent-ui-testing-vercel.md)，PR #129）。UI SDK 的 agent bridge 在它自己的 benchmark 裡快很多，原因有兩個：agent 直接讀結構化的狀態，以及 `act` 直接呼叫元件的 API、跳過真實輸入。前一半值得照做，就是這裡的 snapshot；後一半對 Kushi 正好相反。

## 為什麼「直接套用意圖會更快」不是改進

Kushi 的編輯器是自己寫的 contenteditable（[ADR 0002](0002-write-our-own-editor.md)）。一次按鍵要經過這幾步才變成畫面：瀏覽器發出 `keydown`、`beforeinput` 或 `composition*` 事件，輸入層（`editIntentForInput`）把事件轉成 `EditIntent`，`applyEditIntent` 更新模型，再重新渲染；組字期間瀏覽器自己改 DOM，`compositionend` 時才從 DOM 讀回組好的文字、對齊回模型（見 [editor-input.md](../agents/editor-input.md)）。

最容易壞的就是前面那一段：事件轉成意圖、組字對齊，而且不同瀏覽器與輸入法的事件順序各不相同。`applyEditIntent` 是 editor/core 的純函式，已經有單元測試守著；直接把 `EditIntent` 套到模型上，跳過的正是最需要驗證的那一層。用捷徑驗證過的行為，換成真的鍵盤或注音輸入法時仍可能是壞的，所以這種捷徑會讓驗證變快，卻不再驗證到 bug 最常出現的地方。

## Considered Options

- **UI SDK 的 agent bridge**（`snapshot`／`query`／`act`）：bridge 只看得到 UI SDK 元件，Kushi 沒有用任何 UI SDK 元件，自訂的 contenteditable 編輯器也沒有對應的元件，snapshot 會是空的。它的 `act` 直接呼叫元件的 API、不模擬指標或鍵盤輸入，就算包成元件，也一樣繞過 `beforeinput` 與組字。
- **accessibility tree 加 ref 的瀏覽器工具**（例如 `agent-browser`、`playwright-cli`）：可以用來探索一般的 UI，但編輯器在 accessibility tree 裡沒有 textbox 角色，頂多是一個可點擊的節點；tree 也看不出哪幾行顯示原文、連結有沒有展開、模型與畫面是否一致。`agent-browser` 沒有組字的指令，送不出 `compositionstart`／`compositionend`。agent 要用哪個瀏覽器工具不由這份 ADR 決定，它們都能透過 `page.evaluate` 呼叫 dev 下的 snapshot 與一致性檢查。
- **直接套用 `EditIntent`**：最快、最穩，但跳過輸入層，理由見上一節。

## Consequences

- agent 與測試共用同一套觀察工具：snapshot、一致性檢查與 `settled()`。操作一律走真實輸入，送出之後 `await settled()`，再讀 snapshot。
- snapshot 與一致性檢查**只觀察、不操作**：它們讀 DOM 與模型，不改模型、不派發事件，也不提供任何修改編輯器的入口。
- 正式版不包含 snapshot 與一致性檢查的程式：它們放在獨立的模組，只有測試與 dev build 會 import，使用者的 bundle 大小與打字效能不受影響。
- CDP 只有 Chromium 有，所以用真實輸入驗證組字的部分只能在 Chromium 跑；真實輸入法的事件順序仍要靠錄製重播與人工檢查（見 [editor-input.md](../agents/editor-input.md)）。
- 之後如果有人想加「直接套用意圖」的測試工具來加速，先回來看這份 ADR：要加速，就讓觀察更便宜（snapshot 讀得更少、`settled()` 等得更準），而不是跳過輸入。
