# 執行 implement-spec

用 `implement-spec` skill 實作一份 spec 時，這個 repo 另外要遵守的規則。流程本身照 skill；跟 skill 不同的地方以這份為準。

## 分支與 PR

- 一份 spec 一個 PR，從整合分支（integration branch）到 `main`。ticket 的分支合進整合分支，不直接合進 `main`，也不各自開 PR。
- 沒有衝突的合併由主 agent 自己做（`git merge --no-ff`），有衝突才派 merger subagent。
- 第一個 ticket 合併、檢查通過後，就 push 整合分支並開 draft PR。CI 只在 PR 上跑，而它的 `firefox` job 是第一次完整的 Firefox 測試；最後的 review 之前先看它的結果。
- ticket 的分支合併後，就移除那個 implementer 的 worktree，不要留到最後，免得佔滿磁碟。

## 檢查

- implementer 跑 `pnpm check:fast`，加上自己改到、或行為受影響的瀏覽器測試檔，不跑完整的 `pnpm check`。同時跑好幾份完整的瀏覽器測試會讓機器過載，對負載敏感的測試就會紅。
- implementer 只有在 ticket 牽涉 Firefox 特有的行為時，才在本機跑 Firefox。
- 主 agent 每次合併後，在整合分支上跑一次完整的 `pnpm check`。
- 直接跑 `pnpm check`，不要接 `| tail`。它本來就只印失敗的部分，接了 pipe 會蓋掉 exit code，曾經因此把沒通過的分支推上去。
- 會寫檔案的測試失敗時，先跑 `df -h /` 再判斷是不是不穩（flaky）：磁碟滿了看起來一樣。

## Review

- ticket 動到同步、刪除或改名時，合併後馬上做 Spec 那一軸的 review，通過了才派依賴它的 ticket。這些地方出錯可能弄丟內容。
- Standards 那一軸只在全部完成後做一次。
- 最後的 code review 找到的問題，交給同一個 fixer agent 一次修完。

## UI ticket

- 把設計稿交給 implementer，要求它截圖跟設計稿比對。
- spec 和 ticket 都沒有附連結時，先到使用者的 Design canvas 裡找；找不到就問使用者。

## 效能量測

- spec 或 ticket 要求時才量，不要在 brief 裡自己加。量測時機器不能有其他工作，其他 agent 都得等。
- 好幾個 ticket 都要量時，等它們都合併後，最後一起量一次。
