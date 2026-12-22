/** The previews (預覽) of the notes in the note list, read as their rows come into view. */
import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import { type VaultFiles, vaultFilesOf } from "@kushi/core/core/links/index.ts";
import type { Clock } from "@kushi/core/core/saving/index.ts";
import type { NotePath, Vault } from "@kushi/core/core/vault/index.ts";
import { previewOf } from "@kushi/core/editor/core/index.ts";
import { panic } from "@kushi/core/lib/result/index.ts";
import type { Capabilities, ExtendedCapabilities } from "@kushi/core/sync/capabilities.ts";
import { remoteOf } from "../../adapters/remote-vault.ts";
import type { ThumbnailCache } from "../../adapters/thumbnail-cache.ts";
import { thumbnailSource } from "../../adapters/thumbnail-source.ts";
import { createReadsByVersion, type ListedVersions, type ReadAt } from "./reads-by-version.ts";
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
 * once a version, and again once the listing has another. So is the
 * thumbnail of its first image, once a version of the image.
 */
export type NotePreviews = {
  /** The preview of the note at `path`; undefined until it is read, and while it cannot be. */
  readonly of: (path: NotePath) => ShownPreview | undefined;
  /**
   * The thumbnail (縮圖) of the first image of the note at `path`, as a URL;
   * undefined when it has none, until it is read, and while it cannot be.
   * The older image's stays only while the changed one's is being read.
   */
  readonly thumbnailOf: (path: NotePath) => string | undefined;
  /** Calls `listener` each time the preview or the thumbnail of `path` changes. Returns a function that unsubscribes. */
  readonly subscribe: (path: NotePath, listener: () => void) => () => void;
  /** Says whether the row of `path` is in view or about to be scrolled into it. */
  readonly setNear: (path: NotePath, near: boolean) => void;
};

/** What is kept of a note read. */
type NoteRead = {
  readonly shown: ShownPreview | undefined;
  /** The note's text when it may embed an image, to find which among the files as they change. */
  readonly text: string | undefined;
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

/** The first line needs none of the vault's files; the image is found on its own (`imageNow`). */
const NO_FILES = vaultFilesOf([]);

const NOT_DOWNLOADED: NoteRead = { shown: { _tag: "NotDownloaded" }, text: undefined };

const noteRead = (path: NotePath, text: string): NoteRead => ({
  shown: { _tag: "Read", firstLine: previewOf(NO_FILES, { path, text }).firstLine },
  text: text.includes("![") ? text : undefined,
});

export const createNotePreviews = (
  vault: Vault,
  listing: VaultListing,
  capabilities: Capabilities,
  { clock, thumbnailCache }: { readonly clock: Clock; readonly thumbnailCache: ThumbnailCache },
): NotePreviews => {
  const { readMany } = capabilities;
  const remote = remoteOf(vault);
  const near = new Set<NotePath>();
  /** Those that came near since the last were read. */
  const arrived = new Set<NotePath>();
  /** Whether `takeArrived` is to run. */
  let settling = false;
  const listeners = new Map<NotePath, Set<() => void>>();
  const tell = (path: NotePath) => {
    for (const listener of listeners.get(path) ?? []) listener();
  };

  let versions: { readonly of: unknown; readonly byPath: ListedVersions } = {
    of: undefined,
    byPath: new Map(),
  };
  const listedVersions = (): ListedVersions => {
    const files = listing.noteListFiles();
    if (versions.of !== files) {
      versions = {
        of: files,
        byPath: new Map(files?.map(({ path, version }) => [path, version?.token])),
      };
    }
    return versions.byPath;
  };

  // The notes' texts ------------------------------------------------------

  const readBatch = async (
    paths: readonly NotePath[],
    listed: ListedVersions,
    read: ExtendedCapabilities["readMany"],
  ): Promise<ReadonlyMap<NotePath, ReadAt<NoteRead>>> => {
    const batch = await read(paths);
    if (batch._tag === "Err") return new Map();
    const { notes: found, notDownloaded } = batch.value;
    return new Map<NotePath, ReadAt<NoteRead>>([
      // Neither read nor to be downloaded: there is no text to show at the version listed.
      ...paths.map((path) => [path, { value: undefined, version: listed.get(path) }] as const),
      ...found.map(
        ({ path, text, version }) =>
          [path, { value: noteRead(path, text), version: version.token }] as const,
      ),
      ...notDownloaded.map(
        (path) => [path, { value: NOT_DOWNLOADED, version: undefined }] as const,
      ),
    ]);
  };

  const readOne = async (path: NotePath, listed: string | undefined): Promise<ReadAt<NoteRead>> => {
    const note = await vault.readNote(path);
    if (note._tag === "Ok") {
      const { text, version } = note.value;
      return { value: noteRead(path, text), version: version.token };
    }
    // Not text at the version listed, whenever it is read.
    if (note.error._tag === "NotUtf8") return { value: undefined, version: listed };
    // A local copy still downloading reads what is not in its folder yet from the server.
    return note.error._tag === "VaultAccessFailed" && remote?.online() === false
      ? { value: NOT_DOWNLOADED, version: undefined }
      : undefined;
  };

  const notes = createReadsByVersion<NoteRead>({
    wanted: () => near,
    listed: listedVersions,
    ...(readMany === undefined
      ? {
          size: 1,
          atOnce: READS_AT_ONCE,
          read: async (paths, listed) =>
            new Map(
              await Promise.all(
                paths.map(async (path) => [path, await readOne(path, listed.get(path))] as const),
              ),
            ),
        }
      : { size: BATCH, atOnce: 1, read: (paths, listed) => readBatch(paths, listed, readMany) }),
    changed: (paths) => {
      for (const path of paths) tell(path);
      readImages();
    },
  });

  // Their images ----------------------------------------------------------

  /** The first image of each note, as found in `note` among the vault's files `among`. */
  const images = new Map<
    NotePath,
    {
      readonly note: NoteRead | undefined;
      readonly among: VaultFiles | undefined;
      readonly image: NotePath | undefined;
    }
  >();
  /** The first image of the note at `path` now; found again only when the note or the vault's files changed. */
  const imageNow = (path: NotePath): NotePath | undefined => {
    const note = notes.of(path);
    const among = listing.files();
    const last = images.get(path);
    if (last !== undefined && last.note === note && last.among === among) return last.image;
    const image =
      note?.text === undefined || among === undefined
        ? undefined
        : previewOf(among, { path, text: note.text }).image;
    images.set(path, { note, among, image });
    if (last?.image !== image) tell(path);
    return image;
  };

  const source = thumbnailSource(vault, capabilities, thumbnailCache);
  const thumbnails = createReadsByVersion<string>({
    wanted: () => [...near].map(imageNow).filter((image) => image !== undefined),
    listed: listedVersions,
    size: 1,
    atOnce: source.atOnce,
    read: async (paths, listed) =>
      new Map(
        await Promise.all(
          paths.map(async (path) => {
            const version = listed.get(path);
            const found = await source.read(path, listed);
            // Not to be had now: none until it is, as the one kept may be of an older image.
            return [
              path,
              found === undefined
                ? { value: undefined, version: undefined }
                : { value: found.url, version },
            ] as const;
          }),
        ),
      ),
    changed: (read) => {
      for (const [path, { image }] of images) {
        if (image !== undefined && read.includes(image)) tell(path);
      }
    },
  });
  const readImages = () => thumbnails.readWanted();

  // What has them read ----------------------------------------------------

  const readNear = () => {
    notes.readWanted();
    readImages();
  };
  const tryAgain = () => {
    notes.tryAgain();
    thumbnails.tryAgain();
  };

  const takeArrived = () => {
    settling = arrived.size > 0;
    if (!settling) return;
    for (const path of arrived) near.add(path);
    arrived.clear();
    readNear();
    clock.after(SETTLE_MS, takeArrived);
  };

  listing.subscribe(tryAgain);
  // Told after `subscribe`'s of a listing, and of a write alone.
  listing.subscribeNoteListFiles(readNear);
  let online = remote?.online();
  remote?.subscribe(() => {
    const now = remote.online();
    if (now === online) return;
    online = now;
    if (!now) return;
    tryAgain();
    readNear();
  });

  return {
    of: (path) => notes.of(path)?.shown,
    thumbnailOf: (path) => {
      const image = images.get(path)?.image;
      return image === undefined ? undefined : thumbnails.of(image);
    },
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

/** What `of` gives for the note at `path`, kept current. */
const useOfNote = <T>(path: NotePath, of: (previews: NotePreviews) => T): T => {
  const previews = useNotePreviews();
  const subscribe = useCallback(
    (listener: () => void) => previews.subscribe(path, listener),
    [previews, path],
  );
  return useSyncExternalStore(subscribe, () => of(previews));
};

/** The preview of the note at `path`, kept current; undefined until it is read. */
export const useNotePreview = (path: NotePath): ShownPreview | undefined =>
  useOfNote(path, (previews) => previews.of(path));

/** The thumbnail (縮圖) of the first image of the note at `path`, as a URL, kept current; undefined while it has none. */
export const useNoteThumbnail = (path: NotePath): string | undefined =>
  useOfNote(path, (previews) => previews.thumbnailOf(path));
