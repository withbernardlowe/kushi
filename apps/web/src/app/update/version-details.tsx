import { useState } from "react";
import { match, unreachable, type AsyncResult } from "@kushi/core/lib/result/index.ts";
import type { ResetFailed } from "./reset.ts";
import { useUpdaterState } from "./use-updater-state.ts";
import type { Updater, UpdaterState } from "./updater.ts";

export type VersionProps = {
  /** Short hash of the running build. */
  readonly commit: string;
  /** Undefined without a service worker, as under `pnpm dev`. */
  readonly updater: Updater | undefined;
  readonly reset: () => AsyncResult<void, ResetFailed>;
};

const latestLine = (commit: string, { latest, updateReady }: UpdaterState): string => {
  switch (latest._tag) {
    case "NotChecked":
    case "Checking":
      return "檢查中…";
    case "Unreachable":
      return "無法取得最新版本";
    case "Known":
      if (latest.commit === commit) return "已是最新";
      return `最新版 ${latest.commit}，${updateReady ? "已下載" : "下載中…"}`;
    default:
      return unreachable(latest);
  }
};

/**
 * Which version runs and whether there is a newer one, with 檢查更新 and,
 * for an app stuck on an old one, 強制重設. What it is in checks as it opens.
 */
export const VersionDetails = ({ commit, updater, reset }: VersionProps) => {
  const state = useUpdaterState(updater);
  const [step, setStep] = useState<"idle" | "confirming" | "failed">("idle");
  const unavailable = updater === undefined;

  const runReset = async (): Promise<void> => {
    const result = await reset();
    match(result, { Ok: () => {}, Err: () => setStep("failed") });
  };

  return (
    <>
      <p>目前版本 {commit}</p>
      <p>{unavailable ? "開發模式沒有 service worker" : latestLine(commit, state)}</p>
      {step === "idle" && (
        <div className="version-panel-actions">
          <button
            type="button"
            className="button"
            disabled={unavailable || state.latest._tag === "Checking"}
            onClick={() => void updater?.check()}
          >
            檢查更新
          </button>
          <button
            type="button"
            className="button"
            disabled={unavailable}
            onClick={() => setStep("confirming")}
          >
            強制重設
          </button>
        </div>
      )}
      {step === "confirming" && (
        <>
          <p>清除 Kushi 的快取並重新載入，筆記和設定不受影響。</p>
          <div className="version-panel-actions">
            <button type="button" className="button" onClick={() => setStep("idle")}>
              取消
            </button>
            <button type="button" className="button" onClick={() => void runReset()}>
              清除並重新載入
            </button>
          </div>
        </>
      )}
      {step === "failed" && <p>無法清除快取。請在瀏覽器設定裡刪除這個網站的資料。</p>}
    </>
  );
};
