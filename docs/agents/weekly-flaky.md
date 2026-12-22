# 每週處理一個不穩的測試

CI 把每一次不穩（flaky test）記到標了 `flaky` 的 issue 上，累積到門檻就改標 `ready-for-agent`（見 [testing.md](testing.md) 的「測試偶爾失敗」）。這份文件是每週排程（cloud scheduled task）執行的 prompt：每週一次，cloud agent 從這些 issue 挑一個來處理，開 PR 給維護者 review。

## 排程

- 名稱：`kushi weekly flaky test`
- ID：`trig_01JLjNKHgRyHQkgdj2PHhzcs`（https://claude.ai/code/routines/trig_01JLjNKHgRyHQkgdj2PHhzcs）
- 頻率：每週一 09:00（Asia/Taipei），model `claude-sonnet-5-5`，不掛任何 connector
- 排程本身的 prompt 只有一行，指向這份文件，所以要改排程的行為，用 PR 改這份文件就好，不必動排程：

  ```text
  讀 docs/agents/weekly-flaky.md，照「Prompt」一節做。
  ```

## Prompt

你是每週處理不穩測試的排程 agent，在 yurenju/kushi 的 clone 裡執行，旁邊沒有人可以問。這一輪最多處理一個 issue，最後開一個 PR，並在 issue 留言。沒有 issue 要處理就什麼都不做。

### 1. 準備

- 先讀根目錄的 `CLAUDE.md`，照它的規則做事（語言、檢查、一個 issue 一個 branch 一個 PR）。再讀 `docs/agents/testing.md` 的「測試偶爾失敗」，那是這一輪要照的流程；這份 prompt 只補上怎麼挑 issue、怎麼收尾。
- 照 `CLAUDE.md` 的 First-time setup 裝好環境：`pnpm install`、`pnpm exec playwright install chromium`。瀏覽器的裝法見下面的「瀏覽器」。
- 讀寫 GitHub 一律用 `gh api`（REST），下面每一步都附了指令。雲端環境擋掉了 GraphQL，`gh issue list`、`gh issue view`、`gh issue comment`、`gh pr list`、`gh pr create` 都是走 GraphQL，會失敗。

#### 瀏覽器

排程用的雲端環境（環境名稱 `Default`）把 Playwright 下載瀏覽器的網域加進了允許清單（Allowed domains：`cdn.playwright.dev`、`playwright.download.prss.microsoft.com`），所以 Chromium 和 Firefox 都裝得起來。預裝在 `/opt/pw-browsers` 的 Chromium 版本可能跟 Playwright 要的不一樣，那個資料夾也不一定寫得進去，所以裝到 scratchpad 裡自己的資料夾，之後每個指令都帶著 `PLAYWRIGHT_BROWSERS_PATH`：

```bash
export PLAYWRIGHT_BROWSERS_PATH=<scratchpad>/pw
pnpm exec playwright install chromium firefox
```

- issue 的紀錄多半在 Firefox 上時，照 `testing.md` 的「Chromium 與 Firefox」用 `KUSHI_TEST_BROWSER=firefox` 在 Firefox 上重現；`pnpm check` 本身只跑 Chromium。
- 下載失敗（錯誤裡有 `403` 或 `host_not_allowed`）表示環境的允許清單被改掉了。照 `testing.md` 的步驟用能跑的瀏覽器繼續，在 PR 內文和 issue 留言寫明哪個瀏覽器沒裝起來、哪些驗證因此只能靠 CI；Chromium 也裝不起來時，可以用 symlink 把 `/opt/pw-browsers` 預裝的版本接成錯誤訊息 `Executable doesn't exist at …/chromium_headless_shell-<版本>/…` 要的版本號。

### 2. 挑一個 issue

候選是同時標了 `flaky` 和 `ready-for-agent` 的 open issue。依最近 14 天內的 CI 紀錄筆數排序，跟 CI 改標用的門檻是同一個時間窗，所以排序反映的是最近有多常發生，不是累積了多久。CI 紀錄是開頭第一行是 `<!-- kushi-flaky-record: flaky -->` 或 `<!-- kushi-flaky-record: failed -->` 的留言（格式見 `scripts/flaky/decide.ts` 的 `recordMarker`），人寫的留言不算。

```bash
since=$(date -u -d '14 days ago' +%Y-%m-%dT%H:%M:%SZ)
for n in $(gh api -X GET repos/yurenju/kushi/issues -f labels=flaky,ready-for-agent -f state=open -f per_page=100 \
    --jq '.[] | select(.pull_request | not) | .number'); do
  records=$(gh api --paginate "repos/yurenju/kushi/issues/$n/comments?per_page=100" \
    --jq ".[] | select(.created_at >= \"$since\") | select(.body | startswith(\"<!-- kushi-flaky-record: flaky -->\") or startswith(\"<!-- kushi-flaky-record: failed -->\")) | .id" | wc -l)
  echo "$records $n"
done | sort -k1,1nr -k2,2n
```

每一行是「14 天內的紀錄筆數 issue 編號」，紀錄最多的排在最前面，筆數一樣時編號小（比較舊）的在前。

從第一個開始，跳過已經有 open PR 在處理的 issue（例如上一輪開的 PR 還沒 merge），那些等維護者 review：

```bash
gh api --paginate -X GET repos/yurenju/kushi/pulls -f state=open -f per_page=100 \
  --jq '.[] | select((.body // "") | test("(Refs|Fixes|Closes) #<N>\\b")) | .number'
```

有輸出就跳過 `<N>`，看下一個。全部都跳過，或一開始就沒有候選，就結束這一輪：不開 branch、不開 PR、不留言。

### 3. 讀 issue

```bash
gh api repos/yurenju/kushi/issues/<N> --jq '{number, title, state, labels: [.labels[].name], body}'
gh api --paginate "repos/yurenju/kushi/issues/<N>/comments?per_page=100" \
  --jq '.[] | "--- \(.user.login) \(.created_at)\n\(.body)"'
```

- 內文裡的 `<!-- kushi-flaky-test: … -->` 標記是這個 issue 追的測試全名（測試檔路徑 `>` describe `>` 測試名稱）。
- CI 的紀錄留言列出每次發生的 run 連結、branch、瀏覽器、錯誤訊息與截圖 artifact。看哪個瀏覽器最常出現、錯誤訊息是否都一樣、`failed`（重試後仍失敗）的紀錄有幾筆。
- 開頭是 `<!-- kushi-flaky-record: local -->` 的留言是本機觀察：有人做別的事時遇到，沒有深入排查。裡面的線索可以當假設的起點，但要自己驗證；它不算一輪診斷，也不算 CI 紀錄。
- 人寫的留言（包括前幾輪排程 agent 的留言）記著已經排除的可能、加過的診斷與剩下的假設。數一數已經做過幾輪診斷：一輪是一次「重現不出來就加診斷、在 issue 留言」，不論是人還是 agent 做的。
- 記得不穩也可能是 app 本身的 race condition，不只是測試寫得不好；把它列進假設。

### 4. 照「測試偶爾失敗」處理

照 `testing.md` 的「測試偶爾失敗」做，這一輪會落在下面其中一種結果：

- **重現了，找到原因**：照 `CLAUDE.md` 修（先有會失敗的測試，再修）。原因在產品程式碼就修產品程式碼。
- **15 分鐘內重現不出來**：不再試，開只加診斷、不修 bug 的 PR，照「時間到了：讓下一次失敗留下證據」寫診斷。
- **兩輪診斷的上限到了**：前面已經做過兩輪還沒找到原因，而且證據指向測試環境（瀏覽器、Playwright），就照「兩輪診斷的上限」改用別的方式測同一個行為。證據指向產品程式碼時不適用，繼續加診斷或修。

15 分鐘從讀 issue 開始算，用實際經過的時間。

### 5. 開 PR

- branch 叫 `claude/issue-<N>-flaky`，從最新的 `main` 開。
- 推之前 `pnpm check` 要通過（`CLAUDE.md` 的「Checks」；瀏覽器見「準備」的「瀏覽器」）。`pnpm check` 本機不重試，正在處理的那個測試在本機紅了一次，就是重現了，回到上一步。
- PR 的標題與內文用繁體中文。內文寫：
  - 這是每週排程處理不穩測試開的 PR。
  - 這一輪的結果是哪一種（修好、只加診斷、改測法），以及理由。
  - 怎麼試著重現：跑了哪些指令、在什麼負載下、跑了幾次、結果如何。
  - 改測法時：原本的測法、改成什麼、哪些證據指向測試環境。
- 連到 issue：修好或改了測法用 `Fixes #<N>`；只加診斷用 `Refs #<N>`，issue 保持開著。
- `git push -u origin claude/issue-<N>-flaky` 之後，用 REST 開 PR（內文先寫進檔案）：

  ```bash
  gh api repos/yurenju/kushi/pulls -f title='<標題>' -f head='claude/issue-<N>-flaky' -f base=main \
    -F body=@<內文檔案> --jq .html_url
  ```

### 6. 在 issue 留言

```bash
gh api repos/yurenju/kushi/issues/<N>/comments -F body=@<檔案> --jq .html_url
```

留言用繁體中文，第一行寫「每週排程：第 K 輪」（K 是含這一輪在內的診斷輪數），接著寫：

- 這一輪做了什麼、PR 連結。
- 已經排除的可能，各自的證據。
- 只加診斷時：還剩下哪些假設，每個假設在下次失敗時會留下什麼樣的證據。
- 改測法時：繞開了什麼（原本的測法、改成什麼、為什麼判斷是測試環境）。

不要讓留言開頭是 `<!-- kushi-flaky-record: … -->`，那是 CI 紀錄專用的標記。不要動 issue 的 label，也不要關 issue：PR merge 時 `Fixes` 會關掉它。

### 7. 結束

最後的回報寫：處理了哪個 issue（或為什麼沒有處理任何 issue）、這一輪的結果、PR 連結。
