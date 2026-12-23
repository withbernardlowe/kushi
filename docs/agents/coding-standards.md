# 程式碼準則

能用工具檢查的規則都交給 `pnpm check`，它的錯誤訊息會說明怎麼修。這份文件只寫工具檢查不了的判斷，以及規則背後的理由。

## 工具鏈

- **TypeScript 7**（原生編譯器）負責型別檢查。嚴格度開到最高：`strict`，加上 `noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、`noImplicitOverride`、`noPropertyAccessFromIndexSignature`。
- **Oxlint** 以 `--type-aware` 模式做 lint。typescript-eslint 不支援 TS 7，所以不用 ESLint。專案自己的規則寫成 Oxlint 的 JS plugin。
- **oxfmt** 負責格式化（設定在 `.oxfmtrc.json`），Claude Code 的 hook 在每次編輯後自動跑；手動跑用 `pnpm format`。
- 套件管理用 **pnpm**，整個 repo 是一個 pnpm workspace，見下面的「套件」。

## 型別

- 型別由值推導或在邊界宣告，讓編譯器證明正確。`any`、`as` 斷言、非空斷言 `!` 由 lint 擋下。
- 真的需要斷言時（例如 DOM API 的型別太寬），在上一行加上 lint 例外註解，並在 `--` 後面寫明為什麼這裡安全：
  `// oxlint-disable-next-line typescript/consistent-type-assertions -- <為什麼安全>`。
  用不到的例外註解本身也會被 lint 擋下。`as const` 不算斷言，可以直接用。
- 外部資料（檔案內容、frontmatter、網路回應）在進入程式的那一刻就解析成明確的型別，解析失敗就是預期錯誤，見 [errors.md](errors.md)。

## 套件

repo 是 pnpm workspace（`pnpm-workspace.yaml`）：部署的東西放在 `apps/`，共用的程式碼放在 `packages/`。

- `packages/core`（`@kushi/core`）：`lib/`、`core/`、`editor/core/`、`sync/`，都不碰 DOM。
- `apps/web`（`@kushi/web`）：Kushi app，也就是 `editor/view/`、`adapters/`、`app/`、`src/main.tsx`、靜態檔（`public/`、`index.html`）與 Vite 設定。
- `apps/server`（`@kushi/server`）：伺服器（Worker 與 Durable Object）。
- `apps/cli`（`@kushi/cli`）：發布到 npm 的 CLI。

套件之間的依賴方向由各自的 `package.json` 決定。`@kushi/server` 和 `@kushi/cli` 的依賴裡沒有 React，也沒有 `editor/view`（在 `@kushi/web` 裡）。各套件的 `src/` 只能 import 自己 `package.json` 列出的套件（加上根目錄 `package.json` 給所有套件測試用的工具，例如 Vitest、fast-check），也不能用相對路徑伸進別的套件，這兩件事由 lint（`kushi/package-imports`）擋下。要用別的套件的程式碼，先把它加進 `dependencies`（內部套件寫 `"workspace:*"`），再用套件名稱 import，例如 `@kushi/core/lib/result/index.ts`。內部套件的 `exports` 直接指向 TypeScript 原始碼，不需要 build。

根目錄只放整個 repo 共用的東西：`pnpm check` 與其他 `scripts/`、`lint/`、TypeScript 與 Oxlint 的設定，以及跑所有套件測試的 `vitest.config.ts`。

## 模組分層

每個套件的 `src/` 依下面的順序分層，每一層只 import 自己和上面幾層：

1. `lib/`：通用工具，例如 Result library（`@kushi/core`）
2. `core/`：筆記庫、索引等領域邏輯，不碰 DOM（`@kushi/core`）
3. `editor/core/`：編輯器的純核心，不碰 DOM（`@kushi/core`）
4. `sync/`：同步協定與同步核心，不碰 DOM（`@kushi/core`）
5. `editor/view/`：編輯器的 DOM 層（`@kushi/web`）
6. `adapters/`：檔案系統、wspc drive 等外部儲存（`@kushi/web`）
7. `app/`：React 寫的 UI 外殼（`@kushi/web`）

型別檢查每個套件一個 tsconfig，由根目錄的 `tsconfig.json` 以 project references 串起來：`packages/core/tsconfig.json`、`apps/web/tsconfig.app.json`（app 的原始碼）與 `apps/web/tsconfig.node.json`（app 的 Vite 設定）、`apps/server/tsconfig.json`、`apps/cli/tsconfig.json`，以及 `tsconfig.tools.json`（根目錄的設定檔、`scripts/`、`lint/`）。只有 `apps/web/tsconfig.app.json` 含 DOM 型別，其他套件用到 `document` 或 `window` 會直接編譯失敗。同一個套件裡反向的 import 由 lint（`kushi/layer-imports`）擋下。兩層都需要的型別，放到比較上面（編號較小）的那一層。

轉接器（Adapter）是一個方法都回傳 `AsyncResult` 的 interface，透過參數或建構子傳入。測試時傳入記憶體版本，不使用 DI 框架。

## 瀏覽器支援

- 預設可以使用 Baseline Newly available（新近可用）的功能，不寫 polyfill，也不寫 fallback。
- Chromium 限定的 API，例如 File System Access、EditContext，只能用在本機模式（local mode）。
- 本機模式只支援電腦上的 Chromium。其他部分在 Firefox 上也要能用（CI 有 `firefox` job）。手機（包括 iOS Safari）只走遠端模式（remote mode），所以遠端模式的程式碼不能依賴 Chromium 限定的 API。
- 寫 HTML、CSS 或使用瀏覽器 API 之前，先查 `modern-web-guidance` skill，確認寫法是否現代、是否在 Baseline 範圍內。

## 語言

- 識別字、程式碼註解、commit message 都用英文。
- PR 的標題和說明用繁體中文，識別字、指令、檔名照原樣保留。
- `GLOSSARY.md`、ADR、`docs/` 底下的文件用繁體中文。
- 領域概念的命名照 `GLOSSARY.md`。每個詞條都附有英文名稱，程式碼就用那個英文名稱。
