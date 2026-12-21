# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's issue tracker.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

## `flaky`

`flaky` 不是 triage 狀態，它跟上面五個 label 並存：它標記「這是一個不穩測試（flaky test）的紀錄」，一個 issue 追一個測試，或同一個原因造成的幾個測試。CI 遇到重試後才通過的測試，就用 issue 內文裡的測試全名標記找到這個 issue 留言，找不到就開一個標上 `needs-triage` 和 `flaky` 的新 issue。標記的格式與整個流程見 [testing.md](testing.md) 的「測試偶爾失敗」。

`flaky` issue 一樣經過 triage：`needs-triage` 表示還不值得花力氣，`ready-for-agent` 表示該修了。修好之後關掉 issue，但保留 `flaky` label 和標記：同一個測試再不穩時，CI 會重新打開它，並換回 `needs-triage`，從關掉之後的紀錄重新累積到門檻。

When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from this table.

Edit the "Label in our tracker" column to match whatever vocabulary you actually use.
