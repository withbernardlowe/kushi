# 遠端模式在本機鏡像全部筆記的文字，以通用雲端硬碟當轉接器

> 這份 ADR 只適用於**通用雲端硬碟**。接上 Kushi 伺服器（Kushi Server）時，本機只快取打開過的筆記，需要全部文字的操作交給伺服器，見 [ADR 0011](0011-self-hosted-kushi-server-caches-on-demand-and-does-whole-vault-work.md)。

以通用雲端硬碟當轉接器時，遠端模式（Remote Mode，見 [GLOSSARY](../../GLOSSARY.md)）在本機鏡像（mirror）筆記庫裡**全部筆記的文字**，圖片、PDF 等其他檔案只記在檔案清單裡，用到才下載；筆記庫本身放在使用者既有的**通用雲端硬碟**上，由轉接器（Adapter）讀寫。依據是[遠端筆記庫的研究](../research/2026-12-remote-vault-storage.md)。

鏡像全文是因為 Kushi 的功能本來就假設手上有全部筆記：連結建議與連結解析要整份檔案清單（[ADR 0006](0006-link-suggestions-search-an-in-memory-file-list.md)、[ADR 0007](0007-resolve-links-shortest-path-first.md)），改名時改寫連結要讀過每篇筆記的文字，之後的反向連結與全文搜尋也一樣；離線時也要能編輯任何一篇。調查的軟體（Remotely Save、Joplin、Logseq、Obsidian Sync）都在本機保留全部筆記文字，只有附件會按需下載；Obsidian 官方要求整個筆記庫都在本機，舉的例子正是改名時更新連結。筆記文字很小（研究量的筆記庫 4,323 篇共 11.6 MB），附件大得多（503 MB），所以只鏡像文字。

## 轉接器的最低能力

一個雲端硬碟要能當遠端模式的轉接器，必須有（Kushi 伺服器也提供這些，另外再加上擴充能力）：

1. **整份檔案清單加伺服器給的版本**：用少數幾次請求拿到整個筆記庫的檔案，不必一層層列；每個檔案帶一個每次變更都會變的版本（例如 `entry_version`、`rev`、內容雜湊），不能只靠修改時間。
2. **原子的條件式寫入**：只在版本沒變時寫入，以及「不存在才建立」。沒有這個，Obsidian 同時開著同一個筆記庫時會默默覆蓋另一邊的修改。
3. **能從瀏覽器直接呼叫**：CORS，加上不需要 client secret、能更新 token 的 OAuth（PKCE 加 refresh token）。手機上的 PWA 沒有自己的伺服器可以靠。

強烈建議再有：

4. **變更清單**（cursor）：不必每次重列整份清單。
5. **伺服器端搬移**：保留檔案的身分與歷史，不必用「建新檔再刪舊檔」代替。

**wspc drive 合格**，原本是 M2 的第一個轉接器，但它不會繼續開發，已經放棄（見 ADR 0011）：`manifest` 列出整個 library 並帶 `entry_version`、`since_cursor` 拿變更、`expected_entry_version` 做條件式寫入（`0` 表示必須不存在）、伺服器端搬移、OAuth 2.1 加 PKCE 與 CORS。缺點是沒有目錄、沒有跨檔交易、沒有一次讀很多檔案的 API。**Dropbox 也合格**（遞迴列檔加 cursor、`update(rev)` 條件式寫入、`move_v2`、PKCE 加 refresh token）。

**Google Drive 不合格**：v3 API 沒有伺服器端的條件式寫入（`files.update` 沒有條件參數），沒有遞迴列出資料夾的查詢，純前端拿不到 refresh token，而要打開使用者既有的筆記庫需要 restricted scope `drive`，每年要做付費的第三方安全評估（CASA）。

## Considered Options

- **只列清單、打開筆記時才下載**：本機存得少，但連結建議、改名時改寫連結、反向連結都做不到，離線時也只能打開讀過的筆記。調查的軟體沒有一個對筆記文字這樣做。
- **依賴服務端的搜尋找出連過來的筆記**：離線時不能用，結果也不保證是最新的，而且每個服務的搜尋規則不同。
- **Kushi 自己的後端**（例如 Cloudflare Worker 加 Durable Objects）：可以做原子的多檔改名與伺服器端索引，但要自己負責儲存、備份、帳號與費用，違反「從 client side 開始」，檔案若只存在後端也會失去「同一個筆記庫用 Obsidian 打開」。留到真的需要原子的多檔改名或伺服器端索引時再評估。
  - **已被 [ADR 0011](0011-self-hosted-kushi-server-caches-on-demand-and-does-whole-vault-work.md) 取代**：Kushi 伺服器由使用者自己架，檔案透過 CLI 同步成一般的目錄，Obsidian 照樣能打開。

## Consequences

- 通用硬碟沒有跨檔交易，改名與改寫連結只能分步做：先條件式搬移，再逐篇條件式改寫，未完成的操作記在本機的待送清單（outbox）裡，恢復連線後接著推。這段時間其他裝置上可能暫時看到斷掉的連結。
- 本機鏡像是快取，不是唯一的副本：瀏覽器可能整個清掉一個 origin 的資料，所以未同步的變更要盡快推上去，鏡像要能從遠端重建。
- 第一次鏡像的瓶頸是請求數：逐檔讀取的硬碟（研究裡的 wspc drive）同時發 16 個請求約要 80 秒。第一次鏡像完成前，需要全部筆記的功能（例如改名）要停用。
- 離線時停用改名和搬移，所有遠端轉接器皆然（ADR 0011）。
- `Vault` 介面的版本之後要改成由轉接器決定、`core` 只拿來比相等的值（M2）。
