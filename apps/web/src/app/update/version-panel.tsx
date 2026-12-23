import { useId, useState } from "react";
import { VersionDetails, type VersionProps } from "./version-details.tsx";

/**
 * The commit hash in the corner, which opens a panel to check for a new
 * version, or, when the app is stuck on an old one, to reset it.
 */
export const VersionPanel = (props: VersionProps) => {
  const id = useId();
  // Made again each time it closes, so that a reset half asked for is not there the next time.
  const [closed, setClosed] = useState(0);
  return (
    <>
      <button type="button" className="build-commit" popoverTarget={id}>
        {props.commit}
      </button>
      <div
        id={id}
        popover="auto"
        className="version-panel"
        onToggle={(event) => {
          if (event.newState === "open") void props.updater?.check();
          else setClosed((times) => times + 1);
        }}
      >
        <VersionDetails key={closed} {...props} />
      </div>
    </>
  );
};
