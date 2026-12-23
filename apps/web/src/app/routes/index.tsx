import { createFileRoute } from "@tanstack/react-router";
import { usePhoneLayout } from "../shell/phone-layout.ts";
import { PickANote } from "../vault/pick-a-note.tsx";

/**
 * A vault is open but no note yet. For now it asks to pick one; later it
 * goes back to the note last open. The phone layout has the list page here,
 * which the shell shows.
 */
const Start = () => (usePhoneLayout() ? null : <PickANote />);

export const Route = createFileRoute("/")({ component: Start });
