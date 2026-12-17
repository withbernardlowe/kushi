# kushi

把 Kushi 伺服器上的筆記庫鏡像（mirror）到本機目錄，讓 Obsidian 和 git 可以直接打開。

```sh
kushi login <伺服器網址>
kushi init <目錄> --server <伺服器網址> [--vault <筆記庫>]
kushi import <目錄> --server <伺服器網址> (--vault <筆記庫> | --create <名稱>)
kushi sync [--watch] [--interval <秒>]
kushi status
kushi prune-ignored
kushi search <文字>
kushi logout <伺服器網址>
```

## 改名與搬移

- 在 Obsidian 裡改名或搬移筆記，`kushi sync` 會從內容雜湊（content hash）認出這是改名：伺服器上只搬移檔案、不改寫連結，那篇筆記的歷史保留下來。Obsidian 在本機改寫好的連結，當成一般修改上傳。
- 本機整個目錄改名，伺服器上只發生一次目錄搬移；另一台裝置改名目錄，本機目錄也只做一次 rename，不會刪掉再重新下載。
- `kushi sync --watch` 看到本機目錄有變化時，會等到連續兩次查看都一樣才同步。逐一搬移檔案的目錄改名（例如 Kushi 的本機模式）因此只算一次目錄搬移。
- 搬進被排除的目錄，對同步來說是刪除：伺服器上的進垃圾桶，本機的不動。從被排除的目錄搬出來，當成新建。

### 已知限制

改名之後、還沒同步之前又改了內容，內容雜湊對不上，這次改名會被當成刪除加建立，伺服器上那篇筆記的歷史會從新的路徑重新開始。想保留歷史，就先讓改名同步出去（`--watch` 會自動做），再改內容。
