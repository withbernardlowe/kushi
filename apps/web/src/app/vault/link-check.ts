/** Finding the notes that link to files about to be deleted, while a dialog asks about it. */
import { useEffect, useState } from "react";
import type { VaultFiles } from "@kushi/core/core/links/index.ts";
import { compareNames, isNote, type NotePath, type Vault } from "@kushi/core/core/vault/index.ts";
import { notesLinkingTo } from "@kushi/core/editor/core/index.ts";
import { readNotes } from "./reading-notes.ts";
import { useVault } from "./vault-context.ts";
import { useVaultListing } from "./vault-listing.ts";

/** Where the check is: reading the notes, or done, with the notes that link there, in name order. */
export type LinkCheck =
  | { readonly _tag: "Checking" }
  | { readonly _tag: "Checked"; readonly notes: readonly NotePath[] };

const CHECKING: LinkCheck = { _tag: "Checking" };

/** The notes of `vault`, which holds `files`, that link to any of `targets` from outside them. */
const findLinking = async (
  vault: Vault,
  files: VaultFiles,
  targets: ReadonlySet<NotePath>,
  signal: AbortSignal,
): Promise<readonly NotePath[]> => {
  // An empty folder: nothing can link into it.
  if (targets.size === 0) return [];
  const paths = files.targets
    .map((target) => target.path)
    .filter((path) => isNote(path) && !targets.has(path));
  const { notes } = await readNotes(vault, paths, { signal });
  if (signal.aborted) return [];
  return notesLinkingTo(files, notes, targets).toSorted(compareNames);
};

/**
 * The notes that link to any of the files at `targets`, those at `targets`
 * left out. Checked once, as the component mounts, against the vault as
 * listed then; unmounting it stops the reading. Notes that cannot be read
 * count as linking nowhere, so the check always ends.
 */
export const useLinkCheck = (targets: readonly NotePath[]): LinkCheck => {
  const vault = useVault();
  const listing = useVaultListing();
  const [asked] = useState(() => ({ files: listing.files(), targets: new Set(targets) }));
  const [check, setCheck] = useState<LinkCheck>(CHECKING);
  useEffect(() => {
    const unmounted = new AbortController();
    const { signal } = unmounted;
    let notes: readonly NotePath[] = [];
    const run = async () => {
      if (asked.files !== undefined) {
        notes = await findLinking(vault, asked.files, asked.targets, signal);
      }
    };
    // Even a defect ends the check: it must not leave the files impossible to delete.
    void run().finally(() => {
      if (!signal.aborted) setCheck({ _tag: "Checked", notes });
    });
    return () => unmounted.abort();
  }, [vault, asked]);
  return check;
};
