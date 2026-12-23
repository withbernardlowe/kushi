# 錯誤處理

Kushi 用 `packages/core/src/lib/result/` 裡自己寫的 Result library 處理錯誤，不用 Effect 或 neverthrow，理由見 [ADR 0003](../adr/0003-own-result-library-instead-of-effect.md)。目標是讓每一種可能的失敗都寫在型別上，漏處理就編譯不過。

## 兩種失敗

寫程式時，每個失敗都先判斷它屬於哪一種：

- **預期錯誤**：程式正確也可能發生的事，例如檔案不存在、沒有權限、遠端衝突、frontmatter 格式不對。它一律寫在回傳型別裡：同步的回傳 `Result<T, E>`，非同步的回傳 `AsyncResult<T, E>`。呼叫端一定要處理。
- **缺陷**：只有程式有 bug 時才會發生的事，例如不變條件被破壞、走到理論上到不了的分支。它用 `panic(message)` 或 `unreachable(value)` 丟出，不進型別，也不讓呼叫端處理，該做的是修 bug。

伺服器會執行到的程式（`apps/server`，以及它用到的 `@kushi/core`），`panic` 的 message 不能放路徑、檔名、內容或搜尋字詞：沒接住的例外會連同 message 寫進 Workers Logs（[ADR 0019](../adr/0019-kushi-keeps-its-own-diagnostic-log-on-the-owner-s-server.md)）。寫出是哪個不變條件被破壞就好，需要時加上行號、筆數這類數字或 ID。

判斷不出來的時候，問自己：「使用者或外部環境做了什麼事，會讓這裡失敗？」答得出來就是預期錯誤，答不出來就是缺陷。

## API 一覽

都從 `@kushi/core/lib/result/index.ts` import（`@kushi/core` 裡面用相對路徑）。

- `ok(value)`、`err(error)` 建立 `Result`；`AsyncResult<T, E>` 就是 `Promise<Result<T, E>>`，`async` 函式直接回傳 `ok(...)` / `err(...)` 即可。
- `match(value, handlers)` 依 `_tag` 分派，`Result` 和錯誤 union 都用它：`match(result, { Ok: ({ value }) => …, Err: ({ error }) => … })`。
- `gen(function* () { const a = yield* stepA(); … return x; })` 回傳 `Result`；用 `async function*` 並對每個 `AsyncResult` 寫 `yield* await`，就回傳 `AsyncResult`。遇到第一個 `Err` 就停下並回傳它，generator 裡的 `finally` 仍會執行。
- `mapError(result, (error) => new OtherError(error))` 把 `Err` 裡的錯誤換成另一種，`Ok` 原樣留著；在 `gen` 裡寫 `yield* mapError(...)`。要在 `gen` 裡直接以錯誤結束，寫 `return yield* fail(new SomeError())`（`fail` 就是型別寫成 `Result` 的 `err`，單獨的 `Err` 不能在 `gen` 裡 `yield*`）。
- `panic(message, cause?)` 丟出 `Panic`；`unreachable(value)` 放在窮舉 `switch` 的 `default`，參數型別是 `never`。窮舉的 `switch` 寫了別的 `default`（例如 `return undefined`），`pnpm check` 的 `switch-defaults` 步驟（`scripts/switch-defaults.ts`）會擋下。
- `tryCatch(() => call(), (cause) => new SomeError(cause))` 包同步的例外；`fromPromise(promiseOrThunk, (cause) => new SomeError(cause))` 包 Promise 的 reject。兩者都不攔 `Panic`，缺陷會繼續往外丟。

## 錯誤的寫法

- 每一種預期錯誤是一個帶 `_tag` 字串欄位的類別，`_tag` 和類別名稱相同，例如 `class FileNotFound { readonly _tag = "FileNotFound" }`，並帶上除錯需要的資料（路徑、原始錯誤）。
- 函式的錯誤型別寫成這些類別的 union。處理時用 `match` 窮舉每一個 `_tag`，新增一種錯誤時，所有沒處理到的地方都會編譯失敗。
- 串接多個會失敗的步驟時，用 generator 語法（`yield*`）把它們寫成一條直線，不要層層 `if`。

### 例外：跨 Durable Object RPC 的結果

Durable Object 的方法經由 RPC 回傳時，值會被結構化複製（structured clone），類別的實例到了另一邊只剩一般物件，原型（prototype）和 `Ok`/`Err` 的 `yield*` 都不見了。所以 `apps/server` 裡 Durable Object（`VaultObject`、`AccountObject`）公開給 Worker 呼叫的方法，回傳**帶 `_tag` 的一般物件**，不回傳 `Result` 或錯誤類別：

- `VaultObject` 的操作回傳 `Outcome<T>`（`{ _tag: "Ok", value }` 或 `{ _tag: "Err", error: ErrorBody }`，錯誤就是 API 要回的 body），見 `apps/server/src/vault/vault-object.ts`。
- `AccountObject` 的方法回傳 `{ _tag: "Created" } | { _tag: "NameTaken" } …` 這類 union。

呼叫端照樣用 `_tag` 判斷或 `match` 窮舉。這個例外只限跨 RPC 的回傳值；Durable Object 內部、以及 Worker 這一邊拿到結果之後的程式，仍照上面的規則寫。

### 例外：診斷紀錄自己的失敗

診斷紀錄（Diagnostic Log）的失敗一律安靜略過，缺陷也一樣：記錄、保存和送出都不能影響正在做的事，也不通知使用者。所以它不照上面的規則：

- `Recorder` 的方法不回傳 `Result`，`write` 丟出的任何東西都會被丟掉。
- 保存和送出的轉接器（`EventBuffer`、`DiagnosticStore`、`createDiagnosticsClient`）回傳一般的 Promise，不是 `AsyncResult`，而且約定永遠不會 reject。做不到時給出沒有東西的值，例如 `undefined`、空陣列、`false` 或 `"failed"`。`Outbox` 仍會接住它們的 reject，缺陷只會讓事件不見。

這個例外只限診斷紀錄自己的程式（`packages/core/src/sync/diagnostics/` 和各個 app 裡它的轉接器）。被記錄的操作照常用 `Result` 和 `panic`，不能靠它吞掉錯誤。

## 和外部世界的邊界

瀏覽器 API、第三方套件會 `throw` 或回傳會 reject 的 Promise，用 `tryCatch`（同步）或 `fromPromise`（非同步）包起來，把例外轉成具體的預期錯誤類別。`try/catch` 只出現在這兩個包裝函式裡，`throw` 只出現在 `panic` / `unreachable` 裡，各套件 `src/` 的其他地方都由 lint（`kushi/no-try-catch`、`kushi/no-throw`）擋下。`scripts/`、`lint/` 這些在 Node 跑的工具不受這兩條規則限制。

React 元件和編輯器的 view 層是命令式的程式碼，它們呼叫核心後拿到 `Result`，在呼叫的地方用 `match` 轉成 UI 狀態。

CLI（`apps/cli`）也一樣，錯誤一路保持帶 `_tag` 的型別，到最外層才轉成訊息和結束代碼（exit code）。每個指令的錯誤型別都是 `apps/cli/src/errors.ts` 裡的 `CliError` union，只有一層。core 和登入模組的錯誤不帶伺服器 origin，所以在 CLI 呼叫它們的地方，用窮舉的轉換（`switch` 加 `unreachable`，例如 `fromRequestError`）轉成帶 origin 的 CLI 類別。`runCli` 只在一個地方用 `match`（`describe`）同時決定印什麼和用哪個結束代碼，中間的程式不把錯誤轉成字串。結束代碼是給呼叫 `kushi` 的腳本的約定，表列在 `kushi` 的用法說明裡。新增一種 CLI 錯誤時，沒有在 `describe` 幫它決定訊息和結束代碼，型別檢查就會失敗。
