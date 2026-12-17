import { useUpdaterState } from "./use-updater-state.ts";
import type { Updater } from "./updater.ts";

/**
 * Shown when a new version was found while the app is in use. It has no
 * dismiss button: the only way out is 更新. The status region is always in the
 * page, so screen readers announce the message when it appears.
 */
export const UpdateBar = ({ updater }: { readonly updater: Updater }) => {
  const { updateReady, latest } = useUpdaterState(updater);
  return (
    <div role="status" className="update-bar">
      {updateReady && (
        <>
          <span>有新版本{latest._tag === "Known" && ` ${latest.commit}`}</span>
          <button type="button" className="button" onClick={updater.apply}>
            更新
          </button>
        </>
      )}
    </div>
  );
};
