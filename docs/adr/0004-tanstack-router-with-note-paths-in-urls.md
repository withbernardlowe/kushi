# 用 TanStack Router 的 file-based routing，網址帶著筆記路徑或筆記 ID

Kushi 主要由 AI agent 開發，希望打錯路由路徑或參數時直接編譯失敗，跟 [ADR 0003](0003-own-result-library-instead-of-effect.md) 的想法一致。TanStack Router 對路徑、path params、search params 和 `<Link to>` 都有完整的型別，而且是 TanStack Start 的基礎，之後若需要 server function，可以升級到 Start，路由程式碼繼續沿用。所以 client-side router 選用 TanStack Router，並採用 file-based routing（`@tanstack/router-plugin`）：每個路由一個檔案，放在 `src/app/routes/`，由 plugin 產生 `src/app/routeTree.gen.ts`。

選 router，主要是為了讓開啟的筆記出現在網址裡：點 `[[ ]]` 跳轉時會推進瀏覽器的 history，上一頁、下一頁不用自己寫，M2 上手機後也能拿網址分享或加書籤。網址有兩種形狀：

- `/n/<筆記路徑>`（筆記路徑 / Note Path，見 [GLOSSARY](../../GLOSSARY.md)）：平常瀏覽時的網址，副檔名照實保留，例如 `/n/日記/2026-12-10.md`。網址跟檔案一對一，之後的 `.canvas` 也能用同一種形狀。路由層用 splat param 接整段路徑。
- `/id/<筆記 ID>`（筆記 ID / Note ID）：穩定的連結，筆記搬移、改名後仍然有效。打開時先透過索引找到筆記目前的路徑，再用 replace 導向 `/n/<筆記路徑>`，所以網址列一律顯示筆記實際的位置。筆記 ID 本身怎麼存、什麼時候發，由另一份 ADR 決定。

（2026-12-23 補充）手機版面的目錄頁另有 `/f/<目錄路徑>`（最上層是 `/f`），讓系統返回能一層層退，見[設計系統](../design-system.md)的 MobileShell。目錄和筆記分開寫，因為目錄名稱也可能以 `.md` 結尾。

找不到筆記（路徑不存在、ID 查不到）屬於預期錯誤，畫面上要顯示「找不到筆記」，不能當成缺陷。

## Considered Options

- **React Router（data mode）**：同樣成熟，社群更大。但路徑與參數的型別要另外產生或手寫；它的 framework mode 在 Cloudflare 上不支援 SPA mode，往上升級的路線不如 TanStack Router 到 Start 直接。[研究報告](../research/2026-12-frontend-architecture-on-cloudflare.md)建議先做原型比較，但 TanStack Router 在型別安全上的優勢已經足夠，所以沒有做。
- **TanStack Router 的 code-based routing**：型別安全跟 file-based 一樣，也沒有產生的檔案。但官方不建議大多數 app 用它，Start 的文件也只寫 file-based，升級時大概要改寫。
- **網址不帶筆記，開啟哪篇筆記只放在 app 狀態裡**：比較單純，但跳轉的歷史紀錄就得自己寫，也沒辦法分享或加書籤。
- **網址只用筆記路徑**：最直白，但筆記一搬移，書籤和外部連結就會失效。整理筆記時經常搬移檔案和目錄，所以另外加上 `/id/`。

## Consequences

- 路由程式碼全部放在 `app/` 層：`src/app/router.tsx` 負責建立 router 並宣告 `Register`，`src/main.tsx` 只 render `<RouterProvider>`。`core/` 以下不知道 router 的存在；網址上的筆記路徑，在 `app/` 解析成 `core/` 的型別之後才往下傳。
- `routeTree.gen.ts` 要 commit，oxlint 和 oxfmt 都略過它。`pnpm check` 在型別檢查之前會先用 `tsr generate` 重新產生它；CI 在 check 之後確認它沒有未 commit 的變更。
- path params 和 search params 都是使用者改得到的外部資料，用手寫的 parser 解析：回傳 `Result`，或在參數可以省略時給預設值。不引入 schema library。
- 開啟 `autoCodeSplitting`，每個路由的元件各自打包成一個 chunk，這是 file-based routing 的預設建議；PWA 會預先快取所有 chunk，所以離線時也能切換路由。
- 網址不帶筆記庫（Vault）；之後需要支援多個筆記庫時，預留 `/v/<筆記庫 id>/...` 的形狀。游標位置不放進網址，「回到上次的位置」另外存在本機。PWA 以 standalone 模式從 `start_url: "/"` 啟動，所以本來就不能靠網址恢復上次的位置。
- 測試一律用 `createMemoryHistory` 建一個新的 router 來 render，不碰真的 `window.location`。
