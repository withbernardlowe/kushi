import { createFileRoute } from "@tanstack/react-router";
import { useFolderAddress } from "../shell/addresses.ts";
import { usePhoneLayout } from "../shell/phone-layout.ts";
import { FolderGone } from "../vault/folder-page.tsx";
import { useMoves } from "../vault/moves.ts";
import { PickANote } from "../vault/pick-a-note.tsx";

/**
 * The folder at `/f/<folder path>`, the root at `/f`. The phone layout has
 * the folder page (目錄頁) here, which the shell shows, its top bar with it.
 * On a wider window the shell opens the sidebar's file tree down to the
 * folder, and no note is open yet.
 */
const FolderAt = () => {
  const phone = usePhoneLayout();
  const address = useFolderAddress(useMoves());
  if (phone) return null;
  return address?._tag === "Gone" ? <FolderGone /> : <PickANote />;
};

export const Route = createFileRoute("/f/$")({ component: FolderAt });
