# 本機副本在瀏覽器裡跑 CLI 的同步引擎，和 CLI 共用 `.kushi/local/`

離線存取（Offline Access）的第三項「同步到電腦上的目錄」，也就是本機副本（Local Copy，見 [GLOSSARY](../../GLOSSARY.md)），讓 Kushi 伺服器上的一個筆記庫變成這台電腦上真的檔案。我們決定在瀏覽器裡直接跑 CLI 已經在用的同步引擎（`@kushi/core` 的 `syncMirror`），本機那一邊換成以 File System Access 的 `FileSystemDirectoryHandle` 實作的 `LocalFolder`；綁定和同步狀態存在目錄裡的 `.kushi/local/binding.json` 與 `state.json`，格式和 CLI 完全相同（`@kushi/core/sync/local-state.ts`，CLI 的 `store.ts` 也用它）。token 不放進目錄，app 用自己的登入，CLI 用自己的設定檔。

app 開著時，筆記庫從那個目錄讀寫（和本機模式一樣的檔案存取），每次在 Kushi 裡修改、伺服器推來變更、以及打開時，都跑一次同步。第一次下載還沒完成前，還沒下載到的筆記從伺服器讀，頂列顯示「下載中 n%」；中斷之後，下次打開時引擎靠基準雜湊接著做。同一個筆記庫的同步用 Web Lock 排隊，同一個瀏覽器的兩個分頁不會同時寫 `state.json`。

## Considered Options

- **app 自己寫一套「把本機快取寫成檔案」的同步**：可以沿用遠端模式現有的待送清單和即時推送，但衝突、改名偵測、排除路徑、大小寫衝突這些 CLI 已經處理過、測過的規則都要再寫一次，兩套行為遲早不一致。
- **只讓 CLI 做本機副本，app 只顯示狀態**：不必在瀏覽器裡同步，但使用者一定要另外裝、另外跑 CLI，這正是要解決的問題。
- **app 有自己的狀態檔**：不用遷就 CLI 的格式，但 `kushi sync --watch` 接不了 app 建立的目錄，`kushi init` 綁過的目錄 app 也認不得，同一個目錄會有兩份互相不知道的狀態。

## Consequences

- app 和 CLI 可以輪流同步同一個目錄：Kushi 關著時用 `kushi sync --watch` 接手，打開時 app 接著同步。改 `.kushi/local/` 的格式要同時顧及兩邊，`local-state.test.ts` 和 CLI 的 `store.test.ts` 用同一份文字檢查。
- 同步引擎是「整份比對」的：每次同步列出目錄和伺服器的全部檔案。筆記庫很大時一次同步比遠端模式的增量更新慢，日後太慢再改成增量。
- 本機副本只能用在有 File System Access 的瀏覽器（電腦上的 Chrome、Edge）。沒有 `showDirectoryPicker` 時，「離線存取…」不列這一項。
- 別的程式在目錄裡的修改，app 開著時每隔一段時間看一次目錄，回到 Kushi 時也馬上看，有變就同步；同步過來的修改照常更新目錄樹和打開的筆記。
- 目錄已經有檔案時：筆記庫是空的，先問過再把目錄裡的檔案上傳成筆記庫（頂列顯示「上傳中 n%」），沒有自己的 `.kushi/ignore` 時先寫入預設的排除規則；兩邊都有檔案時拒絕，什麼都不寫，可以另選一個目錄。
- Chrome 重開後目錄的權限常回到 `prompt`：筆記庫先從伺服器讀寫（頂列「同步暫停：需要許可」），按了「繼續使用」重新許可、這段時間的修改都送到伺服器之後，改回從目錄讀寫。
- 停止同步刪掉目錄裡的 `.kushi/local/`，檔案留著，這台裝置改成使用者選的離線存取；離線又有待送修改時先警告。
- 離線也能改名和搬移，在目錄裡改寫連結，恢復連線後用「只搬、不改寫連結」送出，這是 [ADR 0011](0011-self-hosted-kushi-server-caches-on-demand-and-does-whole-vault-work.md)「離線時停用改名」的例外，已記在該 ADR。
