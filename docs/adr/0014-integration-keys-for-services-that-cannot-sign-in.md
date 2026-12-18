# 不會登入的服務用整合金鑰，和 OAuth 並存

[ADR 0012](0012-passkey-only-login-with-the-server-as-its-own-oauth-server.md) 讓 API 只收 OAuth 的 bearer token。webhook relay、自動化腳本這類服務沒有人能在瀏覽器裡用 passkey 同意授權，只能靠一個長期的 refresh token 續命；而伺服器的 refresh token 重用偵測，會在兩個請求同時 refresh 時把整份授權作廢。所以我們加上第二種憑證：擁有者在帳號頁建立的**整合金鑰**。它有自己的範圍（筆記庫、目錄或單一檔案）和能力（讀取、追加、寫入），只顯示一次，伺服器只存 hash，建立後只能改名稱，可以設到期日，可以撤銷。它只用在 `/api/`，MCP 和 Kushi app、CLI 照舊走 OAuth。

## Considered Options

- **不改伺服器，讓服務自己保管 refresh token**：服務要有單一協調點（例如 Durable Object）來排隊 refresh，否則一次重用就會讓整份授權失效；授權的範圍也只能以筆記庫為單位，太寬。
- **OAuth client credentials grant**：仍然是筆記庫層級的 scope，元件也不支援，還要另外做發 client secret 的介面。
- **在 OAuth 授權上加檔案層級的範圍**：會讓同意頁和每個 OAuth client 都變複雜，但需要細範圍的只有這類服務。

## Consequences

- API 現在有兩種 bearer：OAuth token 和整合金鑰，每個端點都要依憑證種類檢查範圍和能力；金鑰第一版只開放列出筆記庫、`list`、`search`、`files`、`append`，結果依範圍過濾。
- 筆記庫的歷史版本除了 grant，也要能記「哪把金鑰改的」。
