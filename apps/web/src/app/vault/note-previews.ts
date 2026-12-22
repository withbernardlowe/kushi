/** The previews (預覽) of the notes in the note list, read as their rows come into view. */
import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import { vaultFilesOf } from "@kushi/core/core/links/index.ts";
import type { NotePath, Vault } from "@kushi/core/core/vault/index.ts";
import { previewOf } from "@kushi/core/editor/core/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import type { Capabilities, ExtendedCapabilities } from "@kushi/core/sync/capabilities.ts";
import { remoteOf } from "../../adapters/remote-vault.ts";
import type { VaultListing } from "./vault-listing.ts";

/** What a note's row shows of its text. */
export type ShownPreview =
  /** The note's first line; undefined when it has none. */
  | { readonly _tag: "Read"; readonly firstLine: string | undefined }
  /** The server cannot be reached and this device never downloaded the note. */
  | { readonly _tag: "NotDownloaded" };

/**
 * The previews of the open vault's notes. Only notes said to be near the
 * view are read, so a vault of thousands is never read through; each is read
 * once a version, and again once the listing has another.
 */
export type NotePreviews = {
  /** The preview of the note at `path`; undefined until it is read, and while it cannot be. */
  readonly of: (path: NotePath) => ShownPreview | undefined;
  /** Calls `listener` each time the preview of `path` changes. Returns a function that unsubscribes. */
  readonly subscribe: (path: NotePath, listener: () => void) => () => void;
  /** Says whether the row of `path` is in view or about to be scrolled into it. */
  readonly setNear: (path: NotePath, near: boolean) => void;
};

/** What reading one note gave; undefined when it could not be read now. */
type Outcome =
  | { readonly shown: ShownPreview | undefined; readonly version: string | undefined }
  | undefined;

/** What is known of a note, and what to tell a reading worth trying again by. */
type Kept = {
  readonly shown: ShownPreview | undefined;
  /** The version `shown` is of; undefined when it is of none. */
  readonly version: string | undefined;
  /** The version listed, and the round, when the note was last asked for. */
  readonly askedAt: string;
  readonly round: number;
};

/** How many notes one batch read asks for: more than the rows near the view, so one is enough. */
const BATCH = 50;

/** How many notes are read at once where there is no batch read (a folder on this computer). */
const READS_AT_ONCE = 8;

/**
 * How long, after some rows came near the view, the next ones wait to be
 * read (ms): those scrolled past meanwhile never are. Reading every note a
 * fast scroll passes made it drop frames, and would download the vault.
 */
const SETTLE_MS = 100;

/** The first line needs none of the vault's files; an image would (`previewOf`). */
const NO_FILES = vaultFilesOf([]);

/** Not listed with a version: no version read is the same, so it is read again at each listing. */
const UNKNOWN_VERSION = "";

const readPreview = (path: NotePath, text: string): ShownPreview => ({
  _tag: "Read",
  firstLine: previewOf(NO_FILES, { path, text }).firstLine,
});

export const createNotePreviews = (
  vault: Vault,
  listing: VaultListing,
  { readMany }: Capabilities = {},
): NotePreviews => {
  const remote = remoteOf(vault);
  const kept = new Map<NotePath, Kept>();
  const near = new Set<NotePath>();
  /** Those that came near since the last were read. */
  const arrived = new Set<NotePath>();
  /** Whether `takeArrived` is to run. */
  let settling = false;
  const reading = new Set<NotePath>();
  const listeners = new Map<NotePath, Set<() => void>>();
  /** Counts the listings and the times the server came back: what could not be read is tried again after each. */
  let round = 0;
  let requests = 0;

  let versions: { readonly of: unknown; readonly byPath: ReadonlyMap<NotePath, string> } = {
    of: undefined,
    byPath: new Map(),
  };
  /** The version of each file as last listed or written. */
  const listedVersions = () => {
    const files = listing.noteListFiles();
    if (versions.of !== files) {
      versions = {
        of: files,
        byPath: new Map(
          files?.map(({ path, version }) => [path, version?.token ?? UNKNOWN_VERSION]),
        ),
      };
    }
    return versions.byPath;
  };

  const isWanted = (path: NotePath): boolean => {
    const listed = listedVersions().get(path);
    if (listed === undefined || reading.has(path)) return false;
    const last = kept.get(path);
    if (last === undefined) return true;
    return last.version !== listed && (last.askedAt !== listed || last.round !== round);
  };

  const readBatch = async (
    paths: readonly NotePath[],
    listed: ReadonlyMap<NotePath, string>,
    read: ExtendedCapabilities["readMany"],
  ): Promise<ReadonlyMap<NotePath, Outcome>> => {
    const batch = await read(paths);
    if (batch._tag === "Err") return new Map();
    const { notes, notDownloaded } = batch.value;
    return new Map<NotePath, Outcome>([
      // Neither read nor to be downloaded: there is no text to show at the version listed.
      ...paths.map((path) => [path, { shown: undefined, version: listed.get(path) }] as const),
      ...notes.map(
        ({ path, text, version }) =>
          [path, { shown: readPreview(path, text), version: version.token }] as const,
      ),
      ...notDownloaded.map(
        (path) => [path, { shown: { _tag: "NotDownloaded" }, version: undefined }] as const,
      ),
    ]);
  };

  const readOne = async (path: NotePath, listed: string | undefined): Promise<Outcome> => {
    const note = await vault.readNote(path);
    if (note._tag === "Ok") {
      const { text, version } = note.value;
      return { shown: readPreview(path, text), version: version.token };
    }
    // Not text at the version listed, whenever it is read.
    if (note.error._tag === "NotUtf8") {
      return { shown: undefined, version: listed };
    }
    // A local copy still downloading reads what is not in its folder yet from the server.
    return note.error._tag === "VaultAccessFailed" && remote?.online() === false
      ? { shown: { _tag: "NotDownloaded" }, version: undefined }
      : undefined;
  };

  /** Reads `paths`, whose versions `listed` has as they are asked for. */
  const readAll = async (
    paths: readonly NotePath[],
    listed: ReadonlyMap<NotePath, string>,
  ): Promise<ReadonlyMap<NotePath, Outcome>> =>
    readMany === undefined
      ? new Map(
          await Promise.all(
            paths.map(async (path) => [path, await readOne(path, listed.get(path))] as const),
          ),
        )
      : readBatch(paths, listed, readMany);

  /** Reads what is near and not read yet, as much at once as the vault takes; the rest follows. */
  const readNear = () => {
    const [size, atOnce] = readMany === undefined ? [1, READS_AT_ONCE] : [BATCH, 1];
    while (requests < atOnce) {
      const paths = [...near].filter(isWanted).slice(0, size);
      if (paths.length === 0) return;
      const asked = { listed: listedVersions(), round };
      requests += 1;
      for (const path of paths) reading.add(path);
      void readAll(paths, asked.listed)
        .then((outcomes) => {
          for (const path of paths) {
            const outcome = outcomes.get(path);
            kept.set(path, {
              // What could not be read again stays as it was.
              shown: outcome === undefined ? kept.get(path)?.shown : outcome.shown,
              version: outcome?.version,
              askedAt: asked.listed.get(path) ?? UNKNOWN_VERSION,
              round: asked.round,
            });
            for (const listener of listeners.get(path) ?? []) listener();
          }
        })
        .finally(() => {
          requests -= 1;
          for (const path of paths) reading.delete(path);
          readNear();
        });
    }
  };

  const takeArrived = () => {
    settling = arrived.size > 0;
    if (!settling) return;
    for (const path of arrived) near.add(path);
    arrived.clear();
    readNear();
    setTimeout(takeArrived, SETTLE_MS);
  };

  listing.subscribe(() => {
    round += 1;
  });
  // Told after `subscribe`'s of a listing, and of a write alone.
  listing.subscribeNoteListFiles(readNear);
  let online = remote?.online();
  remote?.subscribe(() => {
    const now = remote.online();
    if (now === online) return;
    online = now;
    if (!now) return;
    round += 1;
    readNear();
  });

  return {
    of: (path) => kept.get(path)?.shown,
    subscribe: (path, listener) => {
      const ofPath = listeners.get(path) ?? new Set();
      listeners.set(path, ofPath.add(listener));
      return () => {
        ofPath.delete(listener);
        if (ofPath.size === 0 && listeners.get(path) === ofPath) listeners.delete(path);
      };
    },
    setNear: (path, isNear) => {
      if (!isNear) {
        near.delete(path);
        arrived.delete(path);
        return;
      }
      arrived.add(path);
      if (settling) return;
      settling = true;
      // Every row that came near together is asked for together.
      queueMicrotask(takeArrived);
    },
  };
};

/** The root route provides it along with the open vault. */
export const NotePreviewsContext = createContext<NotePreviews | undefined>(undefined);

export const useNotePreviews = (): NotePreviews =>
  useContext(NotePreviewsContext) ?? panic("useNotePreviews outside an open vault");

/** The preview of the note at `path`, kept current; undefined until it is read. */
export const useNotePreview = (path: NotePath): ShownPreview | undefined => {
  const previews = useNotePreviews();
  const subscribe = useCallback(
    (listener: () => void) => previews.subscribe(path, listener),
    [previews, path],
  );
  return useSyncExternalStore(subscribe, () => previews.of(path));
};
