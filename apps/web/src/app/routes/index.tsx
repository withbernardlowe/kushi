import { createFileRoute } from "@tanstack/react-router";

/**
 * A vault is open but no note yet. For now it asks to pick one; later it
 * goes back to the note last open.
 */
const PickANote = () => (
  <div className="main-hint">
    <p>從左邊選一篇筆記。</p>
  </div>
);

export const Route = createFileRoute("/")({ component: PickANote });
