# 內部連結只寫名稱、有同名檔案時，指向路徑最短的那一個

內部連結（Internal Link）和嵌入（Embed，見 [GLOSSARY](../../GLOSSARY.md)）裡寫的目的地，由 `core/links` 的一個純函式對應到筆記庫裡的檔案。嵌入、之後的 `[[ ]]` 點擊跳轉，以及改名、搬移時改寫連結（#20），都用這一個解析器，不各自實作。它只查[記憶體裡的檔案清單](0006-link-suggestions-search-an-in-memory-file-list.md)，不呼叫轉接器（Adapter），是「由路徑算出最短連結文字」（`linkTextOf`）的反方向。規則和 Obsidian 一致：

- 開頭是 `./`、`../` 的，從筆記所在的目錄算；超出筆記庫根目錄就是找不到。
- 其他含 `/` 的，從筆記庫根目錄找完全相符的路徑，不當成某條更長路徑的結尾。
- 只寫名稱的，在整個筆記庫找同名的檔案。
- 名稱和路徑的比對都不分大小寫，但不做全形半形的轉換，和 `linkTextOf` 判斷同名的方式一致。
- 指向筆記時可以省略 `.md`；同時有 `x` 和 `x.md` 時，`[[x]]` 先找筆記。
- 點開頭的目錄裡的檔案找不到。

只寫名稱又有好幾個同名的檔案時，**指向路徑最短的那一個**（以字元數算），一樣短時照字典順序（字串的編碼順序），**不是**同目錄優先。Obsidian 官方論壇的版主說明過，只寫名稱的 `[[A]]` 不管從哪個目錄連過去都會解析到同一個檔案，這是刻意的：同一個名稱在整個筆記庫指向同一個檔案。Obsidian 的官方文件和 `obsidian.d.ts`（`getFirstLinkpathDest`）都沒有寫出確切的規則。

標準 Markdown 圖片 `![說明](目的地)` 的目的地另外用一個變體處理：接受 `<>` 包住的寫法、先解開 `%XX` 編碼（解不開就照原樣），然後先從根目錄找，找不到再從筆記所在的目錄找；`./`、`../` 開頭的只從筆記所在的目錄找。它不在整個筆記庫找同名的檔案。

## Considered Options

- **同目錄優先**：只寫名稱時，先找和筆記在同一個目錄的同名檔案。比較符合直覺，但同一段 `[[A]]` 寫在不同筆記裡會指向不同的檔案，和 Obsidian 刻意的做法相反，從 Obsidian 搬過來的筆記庫在兩邊會連到不同的地方。

## Consequences

- 解析器把每個路徑和名稱建成索引，跟著每次列檔（`vaultFilesOf`）建一次，所以每次重新渲染時都能直接呼叫，不必掃過整份清單。
- 由 `linkTextOf` 寫出的連結文字，解析回去一定是原本的檔案，有 property test 守著。前提是同一個目錄裡沒有只差在大小寫的兩個檔案：連結本來就分不出它們，Obsidian 的筆記庫大多放在不分大小寫的檔案系統上，也放不下這兩個檔案。
- 同名時的優先順序是從論壇的說明推論出來的。之後如果在 Obsidian 裡實測發現不同（例如「路徑最短」其實是看目錄層數），要回頭修這份 ADR 和解析器。
- 參考來源：Obsidian help repo 的 `Internal links.md`、`Embed files.md`、`Basic formatting syntax.md`，`obsidian.d.ts` 的 `getFirstLinkpathDest`，以及 https://forum.obsidian.md/t/absolute-link-path-has-higher-precedence-than-relative-path/69542 。
