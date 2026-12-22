// What an adapter (轉接器) can do beyond the minimum every vault offers.
// A feature asks whether a capability is there and works with or without
// it; it never asks which kind of adapter it has. A generic drive offers
// none of these and is mirrored in full; a Kushi server offers them all.
//
// The shapes below are where each capability starts. The ticket that first
// implements one may refine its signature; what stays is that each is
// optional and looked up by name.
import type { AsyncResult } from "../lib/result/index.ts";
import type { NoThumbnail, Thumbnail } from "./protocol.ts";
import type { SearchHit } from "./search.ts";
import type {
  AlreadyExists,
  ChangedOutside,
  FileNotFound,
  FileVersion,
  NotePath,
  Vault,
  VaultAccessFailed,
} from "../core/vault/index.ts";

/** Why a move done by the server failed. */
export type ServerMoveError = AlreadyExists | ChangedOutside | FileNotFound | VaultAccessFailed;

/** What a rename with links did: the notes whose links it rewrote, at their paths after it. */
export type Relinked = { readonly rewritten: readonly NotePath[] };

/** A note as read in a batch. */
export type BatchNote = {
  readonly path: NotePath;
  readonly text: string;
  readonly version: FileVersion;
};

/**
 * What a batch read gave: the notes read, and those this device does not
 * hold while the server cannot be reached. A path in neither has no text to
 * give: no file is there, or it is not UTF-8.
 */
export type BatchRead = {
  readonly notes: readonly BatchNote[];
  readonly notDownloaded: readonly NotePath[];
};

/** A note's past version, kept by the server. */
export type HistoryEntry = { readonly id: string; readonly savedAt: number };

export type { SearchHit } from "./search.ts";

/** Stops what a subscription started. */
export type Unsubscribe = () => void;

/** The extended capabilities (擴充能力), every one optional. */
export type ExtendedCapabilities = {
  /** Moves a folder with everything inside it in one step (目錄整個搬移), no link rewritten. */
  readonly moveFolder: (from: NotePath, to: NotePath) => AsyncResult<void, ServerMoveError>;
  /**
   * Renames or moves a note, an attachment or a folder and rewrites the
   * links the move changes in every note (ADR 0009), all on the server in
   * one transaction (伺服器端改名並改寫連結). `beforeMove` is called at most
   * once, as late as it can be with what it writes still sent before the
   * move: the editors on what moves stop writing then. A rename refused
   * right away does not call it.
   */
  readonly renameWithLinks: (
    from: NotePath,
    to: NotePath,
    beforeMove?: () => Promise<void>,
  ) => AsyncResult<Relinked, ServerMoveError>;
  /**
   * Hands the file at `path` to the vault's own trash (垃圾桶), from which it
   * can be put back, only if it is still at `expected`. A vault without it
   * keeps deleted files in a folder of its own, by moving them there. Offline
   * the file goes at once and the server is told later; should the file have
   * changed there meanwhile it stays, reported (回報) as not synced.
   */
  readonly trashFile: (
    path: NotePath,
    expected: FileVersion,
  ) => AsyncResult<void, ChangedOutside | FileNotFound | VaultAccessFailed>;
  /**
   * Reads many notes in one request (批次讀取). A note this device holds at
   * the version last listed is given without asking for it, and one asked
   * for is kept on this device. While the server cannot be reached, a note
   * held at an older version is given as it is.
   */
  readonly readMany: (paths: readonly NotePath[]) => AsyncResult<BatchRead, VaultAccessFailed>;
  /**
   * The thumbnail (縮圖) of the image at `path`, made by the server (see
   * `ServerVault.thumbnail`). NoThumbnail: that content never has one, or,
   * without a `hash`, the server is too old to make any. VaultAccessFailed:
   * it cannot be had now; the same request later may work.
   */
  readonly thumbnail: (
    path: NotePath,
  ) => AsyncResult<Thumbnail, NoThumbnail | FileNotFound | VaultAccessFailed>;
  /** Calls `onChange` with each path another device changed, as it happens (即時推送). */
  readonly watch: (onChange: (path: NotePath) => void) => Unsubscribe;
  /** The past versions of a note, newest first, and putting one of them back (歷史和還原). */
  readonly history: {
    readonly list: (
      path: NotePath,
    ) => AsyncResult<readonly HistoryEntry[], FileNotFound | VaultAccessFailed>;
    /**
     * Puts the version `id` back as the note's content, only if the note is
     * still at `expected`; gives its new version.
     */
    readonly restore: (
      path: NotePath,
      id: string,
      expected: FileVersion,
    ) => AsyncResult<FileVersion, ChangedOutside | FileNotFound | VaultAccessFailed>;
  };
  /** Searches the text of every note on the server (搜尋). */
  readonly search: (query: string) => AsyncResult<readonly SearchHit[], VaultAccessFailed>;
};

/** The extended capabilities an adapter has: any of them, or none. */
export type Capabilities = Partial<ExtendedCapabilities>;

/**
 * A vault as an adapter offers it: the minimum every vault has (`Vault`,
 * see ADR 0008), and whatever extended capabilities this adapter adds.
 */
export type VaultAdapter = {
  readonly vault: Vault;
  readonly capabilities: Capabilities;
};
