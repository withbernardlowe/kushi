# 只用 passkey 登入，伺服器自己當 OAuth authorization server，不用 Cloudflare Access

Kushi 伺服器（Kushi Server，見 [ADR 0011](0011-self-hosted-kushi-server-caches-on-demand-and-does-whole-vault-work.md)）只用 passkey 登入，不存密碼。伺服器本身是 OAuth 2.1 authorization server 加 resource server，Kushi app、CLI、MCP client 都走同一套 OAuth 流程拿 token，API 只收 bearer token。同網域的 app 也走 OAuth，不走 cookie 捷徑，所以只有一條登入流程。

- **OAuth**：用 `@cloudflare/workers-oauth-provider`，涵蓋 PKCE（只接受 S256）、動態用戶端註冊、client ID metadata document、token 撤銷、loopback redirect。Kushi app 的 client ID 是它自己網域上的一份描述檔，任何人的伺服器不必事先註冊就認得；MCP client 用動態用戶端註冊；CLI 用 loopback redirect。scope 只有 `read` 和 `write`，使用者在授權頁另外勾選這個 client 能碰哪些筆記庫。元件沒有 refresh token 的重用偵測，由伺服器自己補上：偵測到重複使用就把整串授權作廢。
- **passkey**：用 `@simplewebauthn/server`，一律是 discoverable credential，登入時不必輸入帳號名稱。`pubKeyCredParams` 依序是 ML-DSA-65（-49）、ML-DSA-44（-48）、ES512（-36）、ES384（-35）、RS256（-257）、ES256（-7）、EdDSA（-8），讓 authenticator 選它支援的最前面那個。拒絕 SHA-1 類（RS1）、ES256K，以及 `alg` 和公鑰的曲線或金鑰類型對不上的憑證。每把 passkey 記下它的演算法，用 256-bit 曲線的（ES256、EdDSA）在帳號頁標成「較弱」，提醒之後換掉。驗證 ML-DSA 需要 Workers 實驗性的 `webcrypto_modern_algorithms` compatibility flag。
- **註冊碼**：一次性、附帶角色和用途的碼，由部署精靈產生。「建立擁有者」碼放在設定網址 `/setup#<碼>` 的 `#` 後面，不會進伺服器的 log，用過就失效，之後伺服器上沒有公開的註冊入口；「救回」碼在 passkey 全部遺失或換網域時，在原本的帳號上註冊新的 passkey。能操作 Cloudflare 帳號的人永遠拿得回伺服器。之後的「邀請成員」只是第三種註冊碼。

## Considered Options

- **Cloudflare Access 擋在伺服器前面**：設定簡單，但它管的是瀏覽器的 cookie，官方 Kushi app 從別的網域、CLI、MCP client 都過不了，等於還要另外做一套 token；它也把登入綁在 Cloudflare 的身分服務上，自架的人要多設定一個產品。
- **密碼，或密碼加 passkey**：伺服器上會有可以外洩的密碼，還要做重設密碼，而重設通常要 email。單人自架的情況下，「救回」碼已經涵蓋 passkey 全部遺失。
- **email 連結、備用碼等其他登入或救回方式**：要接 email 服務，或多一份要妥善保管的秘密；部署精靈的救回步驟已經夠用。
- **Better Auth**：功能完整，有 passkey 模組，但它綁在舊版的 SimpleWebAuthn 上，不支援 ML-DSA。是 OAuth 元件出問題時的備案。
- **同網域的 app 用 cookie、跨網域才用 OAuth**：少一次跳轉，但會有兩條登入流程要維護和測試。
- **照 SimpleWebAuthn 的預設演算法順序**：預設只列 EdDSA、ES256、RS256，而且 256-bit 曲線排在最前面，大多數 authenticator 就會選它們；改成較安全的排前面，支援的 authenticator 自然選到較強的。

## Consequences

- passkey 綁定網域（RP ID）。部署精靈在註冊第一把 passkey 之前就問網域，並提醒之後換網域要重新註冊；換網域走救回流程，token 的 issuer 也跟著變，所以每個 client 都要重新授權。
- OAuth 的狀態照元件規定存在 KV；帳號和 passkey 憑證存在獨立的「帳號」Durable Object。
- API 的 CORS 允許任何來源，官方的 app 才能連到任何人的伺服器；登入頁、授權頁、帳號頁用伺服器自己網域的 cookie，不開放 CORS。
- `webcrypto_modern_algorithms` 的 API 若改變，只影響 ML-DSA 這一條驗證路徑。
- Playwright 的軟體 authenticator 只支援 ES256，所以瀏覽器 E2E 裡的 passkey 一律標成「較弱」，這是預期的行為。
