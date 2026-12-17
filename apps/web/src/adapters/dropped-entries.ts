// Reading what was dropped on the app from the computer (Finder, Explorer):
// `DataTransferItem.webkitGetAsEntry()` gives each file or folder, in every
// desktop browser, and a folder is read level by level.
import type { EntryKind, SourceEntry } from "@kushi/core/core/import/index.ts";
import { type AsyncResult, fromPromise, gen, ok } from "@kushi/core/lib/result/index.ts";

/** A dropped file or folder: the part of `FileSystemEntry` reading it needs. */
export type DroppedEntry =
  | {
      readonly isFile: true;
      readonly isDirectory: false;
      readonly name: string;
      readonly file: (
        success: (file: File) => void,
        failure?: (error: DOMException) => void,
      ) => void;
    }
  | {
      readonly isFile: false;
      readonly isDirectory: true;
      readonly name: string;
      readonly createReader: () => {
        readonly readEntries: (
          success: (entries: DroppedEntry[]) => void,
          failure?: (error: DOMException) => void,
        ) => void;
      };
    };

/** The entry a browser gives for a dropped item, as a `DroppedEntry`; undefined if neither kind. */
export const droppedEntryOf = (entry: FileSystemEntry): DroppedEntry | undefined => {
  if (entry instanceof FileSystemFileEntry) {
    return {
      isFile: true,
      isDirectory: false,
      name: entry.name,
      file: (success, failure) => entry.file(success, failure),
    };
  }
  if (entry instanceof FileSystemDirectoryEntry) {
    return {
      isFile: false,
      isDirectory: true,
      name: entry.name,
      createReader: () => {
        const reader = entry.createReader();
        return {
          readEntries: (success, failure) =>
            reader.readEntries(
              (entries) => success(entries.flatMap((inside) => droppedEntryOf(inside) ?? [])),
              failure,
            ),
        };
      },
    };
  }
  return undefined;
};

/** A dropped file or folder could not be read: gone since, or the browser refused. */
export class DropReadFailed {
  readonly _tag = "DropReadFailed";
  constructor(
    readonly path: string,
    readonly cause: unknown,
  ) {}
}

/** What was dropped: the tree to plan with, and each file to read, by its path among what was dropped. */
export type Dropped = {
  readonly source: readonly SourceEntry[];
  readonly files: ReadonlyMap<string, File>;
};

/** Everything in a folder: its reader gives a batch a call (100 in Chromium), then an empty one. */
const entriesIn = async (folder: Extract<DroppedEntry, { isDirectory: true }>) => {
  const reader = folder.createReader();
  const all: DroppedEntry[] = [];
  for (;;) {
    const batch = await new Promise<DroppedEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (batch.length === 0) return all;
    all.push(...batch);
  }
};

/**
 * Reads the dropped `entries`, every level of every folder, leaving out
 * what `isExcluded` says (given the path among what was dropped): an
 * excluded folder is kept, empty, so the import plan can say it is left
 * out, but never read, so a `node_modules` is not walked.
 */
export const readDropped = async (
  entries: readonly DroppedEntry[],
  isExcluded: (from: string, kind: EntryKind) => boolean,
): AsyncResult<Dropped, DropReadFailed> => {
  const files = new Map<string, File>();
  const read = (
    level: readonly DroppedEntry[],
    above: string | undefined,
  ): AsyncResult<SourceEntry[], DropReadFailed> =>
    gen(async function* () {
      const source: SourceEntry[] = [];
      for (const entry of level) {
        const from = above === undefined ? entry.name : `${above}/${entry.name}`;
        const failed = (cause: unknown) => new DropReadFailed(from, cause);
        if (entry.isDirectory) {
          if (isExcluded(from, "folder")) {
            source.push({ kind: "folder", name: entry.name, children: [] });
            continue;
          }
          const inside = yield* await fromPromise(() => entriesIn(entry), failed);
          const children = yield* await read(inside, from);
          source.push({ kind: "folder", name: entry.name, children });
          continue;
        }
        const file = yield* await fromPromise(
          () => new Promise<File>((resolve, reject) => entry.file(resolve, reject)),
          failed,
        );
        source.push({ kind: "file", name: entry.name, size: file.size });
        if (!isExcluded(from, "file")) files.set(from, file);
      }
      return source;
    });
  const source = await read(entries, undefined);
  return source._tag === "Err" ? source : ok({ source: source.value, files });
};
