// What this device sent to the server and no sync state holds yet: the files
// it deleted or made there while the answer was lost, or while the sync they
// were part of failed later on. By the sync state alone, such a delete looks
// like another device's, and so does such a new file; were the user to put
// the file back, or delete it, before the next sync, that sync would undo it.
//
// Kept in memory only, by whoever runs the syncs of a folder: what is in it
// is not known to another tab, nor after Kushi or the CLI starts again.
import { sha256Hex } from "../lib/sha256/index.ts";
import type { ContentHash, ServerVault } from "./protocol.ts";

/** Files sent to the server and not yet in the folder's sync state, by path (NFC). */
export type SentChanges = {
  /** The files deleted there, or that may have been. */
  readonly deleted: Set<string>;
  /** The files made there, or that may have been, each with the hash of what was sent. */
  readonly created: Map<string, ContentHash>;
};

export const noSentChanges = (): SentChanges => ({ deleted: new Set(), created: new Map() });

/** Whether this device sent a change of the file at `raw` (NFC) that no sync state holds. */
export const isSent = (sent: SentChanges, raw: string): boolean =>
  sent.deleted.has(raw) || sent.created.has(raw);

/** Drops the files at `paths` (NFC): the sync state kept in the folder holds them as they are. */
export const forgetSent = (sent: SentChanges, paths: Iterable<string>): void => {
  for (const raw of paths) {
    sent.deleted.delete(raw);
    sent.created.delete(raw);
  }
};

/** Whether a request that failed so may have been carried out all the same. */
const mayBeDone = ({ _tag }: { readonly _tag: string }): boolean =>
  _tag === "ServerUnreachable" || _tag === "ServerFailed";

/** `remote`, which notes in `sent` each file deleted or made through it. */
export const notingSent = (remote: ServerVault, sent: SentChanges): ServerVault => ({
  ...remote,
  create: async (path, content, options) => {
    const answer = await remote.create(path, content, options);
    const raw = path.normalize("NFC");
    if (answer._tag === "Ok" || mayBeDone(answer.error)) {
      sent.created.set(raw, sha256Hex(content));
    }
    // There again for certain: gone later, another device deleted it.
    if (answer._tag === "Ok") sent.deleted.delete(raw);
    return answer;
  },
  deleteFile: async (path, version) => {
    const answer = await remote.deleteFile(path, version);
    const raw = path.normalize("NFC");
    if (answer._tag === "Ok" || mayBeDone(answer.error)) sent.deleted.add(raw);
    // Gone for certain: there again later, another device made it.
    if (answer._tag === "Ok") sent.created.delete(raw);
    return answer;
  },
});
