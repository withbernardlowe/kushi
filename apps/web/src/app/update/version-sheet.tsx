import { type RefObject, useEffect } from "react";
import { BottomSheet } from "../shell/bottom-sheet.tsx";
import { runningBuild } from "./running-build.ts";
import type { Updater } from "./updater.ts";
import { VersionDetails } from "./version-details.tsx";

/** 版本 in the phone layout's vault menu: what the version panel says, in a Bottom Sheet. */
export const VersionSheet = (props: {
  readonly updater: Updater | undefined;
  readonly opener: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
}) => {
  const { updater } = props;
  useEffect(() => void updater?.check(), [updater]);
  return (
    <BottomSheet label="版本" title="版本" opener={props.opener} onClose={props.onClose}>
      {() => (
        <div className="version-sheet">
          <VersionDetails {...runningBuild} updater={updater} />
        </div>
      )}
    </BottomSheet>
  );
};
