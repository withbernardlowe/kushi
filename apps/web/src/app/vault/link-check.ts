/** Finding the notes that link to files about to be deleted, while a dialog asks about it. */
import { useEffect, useState } from "react";
import { type VaultFiles, vaultFilesOf } from "@kushi/core/core/links/index.ts";
import { compareNames, isNote, type NotePath, type Vault } from "@kushi/core/core/vault/index.ts";
import { notesLinkingTo } from "@kushi/core/editor/core/index.ts";
import { readNotes } from "./reading-notes.ts";
import { useVault } from "./vault-context.ts";
import { useVaultListing } from "./vault-listing.ts";

/** What the check found. */
type Found = {
  /** The notes that link there, in name order. */
  readonly notes: readonly NotePath[];
  /** How many notes could not be read: whether they link there is not known. */
  readonly unread: number;
};

/** Where the check is: reading the notes, or done. */
export type LinkCheck = { readonly _tag: "Checking" } | ({ readonly _tag: "Checked" } & Found);

const CHECKING: LinkCheck = { _tag: "Checking" };

/** The notes among `files` whose links to `targets` count: all but those at `targets`. */
const notesToCheck = (files: VaultFiles, targets: ReadonlySet<NotePath>): readonly NotePath[] =>
  // An empty folder: nothing can link into it.
  targets.size === 0
    ? []
    : files.targets
        .map((target) => target.path)
        .filter((path) => isNote(path) && !targets.has(path));

/** Which notes at `paths`, of `vault`, which holds `files`, link to any of `targets`. */
const findLinking = async (
  vault: Vault,
  files: VaultFiles,
  paths: readonly NotePath[],
  targets: ReadonlySet<NotePath>,
  signal: AbortSignal,
): Promise<Found> => {
  const { notes, unread } = await readNotes(vault, paths, { signal });
  return {
    notes: signal.aborted ? [] : notesLinkingTo(files, notes, targets).toSorted(compareNames),
    unread: unread.length,
  };
};

/**
 * The notes that link to any of the files at `targets`, those at `targets`
 * left out. Checked once, as the component mounts, against the vault as
 * listed then; unmounting it stops the reading. Notes that cannot be read
 * are counted, so the check always ends and never passes them for notes
 * without links.
 */
export const useLinkCheck = (targets: readonly NotePath[]): LinkCheck => {
  const vault = useVault();
  const listing = useVaultListing();
  const [asked] = useState(() => ({ files: listing.files(), targets: new Set(targets) }));
  const [check, setCheck] = useState<LinkCheck>(CHECKING);
  useEffect(() => {
    const unmounted = new AbortController();
    const { signal } = unmounted;
    // Listed before anything in the tree can be deleted.
    const files = asked.files ?? vaultFilesOf([]);
    const paths = notesToCheck(files, asked.targets);
    let found: Found = { notes: [], unread: paths.length };
    const run = async () => {
      found = await findLinking(vault, files, paths, asked.targets, signal);
    };
    // Even a defect ends the check, with nothing checked: it must not leave the files impossible to delete.
    void run().finally(() => {
      if (!signal.aborted) setCheck({ _tag: "Checked", ...found });
    });
    return () => unmounted.abort();
  }, [vault, asked]);
  return check;
};
