import { createFileRoute } from "@tanstack/react-router";
import { usePhoneLayout } from "../shell/phone-layout.ts";

/**
 * A vault is open but no note yet. For now it asks to pick one; later it
 * goes back to the note last open. The phone layout has the list page here,
 * which the shell shows.
 */
const PickANote = () => {
  if (usePhoneLayout()) return null;
  return (
    <div className="main-hint">
      <p>從左邊選一篇筆記。</p>
    </div>
  );
};

export const Route = createFileRoute("/")({ component: PickANote });
