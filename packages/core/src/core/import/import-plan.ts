// Importing (匯入): copying files and folders from the computer into the
// vault once, after which the two go their own ways. The plan says what
// goes where before anything is written, so the same plan serves a local
// folder and a Kushi server, and the confirmation can count it.
import { stampOf } from "../saving/conflict-copy.ts";
import { matchKey } from "../vault/match-key.ts";
import { childPath, type NotePath, parseNotePath, splitExtension } from "../vault/note-path.ts";

/** A file or folder as dropped, with everything inside a folder. Names are as the computer gives them. */
export type SourceEntry =
  | { readonly kind: "file"; readonly name: string; readonly size: number }
  | { readonly kind: "folder"; readonly name: string; readonly children: readonly SourceEntry[] };

/** Whether a vault path is a file or a folder. */
export type EntryKind = "file" | "folder";

/** The vault's excluded paths (排除路徑), asked about the path an entry would have in the vault. */
export type ImportExclusions = {
  readonly isExcluded: (path: string, kind: EntryKind) => boolean;
};

export type ImportInput = {
  /** What was dropped, top level first. */
  readonly source: readonly SourceEntry[];
  /** The folder it goes into; undefined for the vault's root. */
  readonly target: NotePath | undefined;
  readonly excluded: ImportExclusions;
  /** Every file and folder the vault has now, by path. */
  readonly existing: ReadonlyMap<string, EntryKind>;
  /**
   * The dropped files (by `from`) whose content is the same as the file the
   * vault has at their path; see `filesToCompare` for which to look at.
   */
  readonly identical: { readonly has: (from: string) => boolean };
  /** When the import happens, for the names of copies. */
  readonly at: Date;
};

/** A dropped file and where it goes. `from` is its path among what was dropped, names as given. */
export type PlannedFile = { readonly from: string; readonly to: NotePath; readonly size: number };

export type ImportPlan = {
  /** Folders to create, each after the folders above it, empty ones too. */
  readonly folders: readonly NotePath[];
  /** Files to create; none is at its path in the vault now. */
  readonly files: readonly PlannedFile[];
  /** Files or folders going in under a new name, as the vault has something else at their path. */
  readonly renamed: readonly { readonly from: string; readonly to: NotePath }[];
  /** Files left out because the vault has the same content at their path. */
  readonly skipped: readonly { readonly from: string; readonly to: NotePath }[];
  /** What the rules leave out: an excluded folder once, never what is inside it. */
  readonly excluded: readonly { readonly from: string; readonly kind: EntryKind }[];
  /** Dropped paths whose names cannot be in a vault (a `\` in them), left out. */
  readonly unnamable: readonly string[];
};

/** A name that cannot be one segment of a vault path. */
const isUnnamable = (name: string): boolean =>
  name === "" || name === "." || name === ".." || name.includes("/") || name.includes("\\");

/** `name` as a copy made by importing: `散步（匯入 12-17 15.02 2）.md`; a folder's name stays whole. */
const importCopyName = (name: string, kind: EntryKind, stamp: string, count: number): string => {
  const [base, extension] = kind === "folder" ? [name, ""] : splitExtension(name);
  return `${base}（匯入 ${stamp}${count === 1 ? "" : ` ${count}`}）${extension}`;
};

type Known = { readonly path: NotePath; readonly kind: EntryKind; readonly planned: boolean };

/**
 * Plans importing `input.source` into `input.target`: the folder structure
 * as it is, empty folders too, merged into folders the vault has. Nothing is
 * written over: a file the vault has at the same path, names matched as
 * macOS and Windows match them (`matchKey`), is skipped when its content is
 * the same and goes in as a copy (`〈名稱〉（匯入 MM-DD HH.mm）.〈副檔名〉`)
 * otherwise. Names go in NFC.
 */
export const planImport = (input: ImportInput): ImportPlan => {
  const known = new Map<string, Known>();
  for (const [raw, kind] of input.existing) {
    const parsed = parseNotePath(raw);
    if (parsed._tag === "Ok")
      known.set(matchKey(raw), { path: parsed.value, kind, planned: false });
  }
  const stamp = stampOf(input.at);
  const folders: NotePath[] = [];
  const files: PlannedFile[] = [];
  const renamed: { from: string; to: NotePath }[] = [];
  const skipped: { from: string; to: NotePath }[] = [];
  const excluded: { from: string; kind: EntryKind }[] = [];
  const unnamable: string[] = [];

  const plan = (path: NotePath, kind: EntryKind) =>
    known.set(matchKey(path), { path, kind, planned: true });

  /** The path of an import copy of `name` in `folder`, one nothing has. */
  const copyPath = (folder: NotePath | undefined, name: string, kind: EntryKind): NotePath => {
    let count = 1;
    let path = childPath(folder, importCopyName(name, kind, stamp, count));
    while (known.has(matchKey(path))) {
      count += 1;
      path = childPath(folder, importCopyName(name, kind, stamp, count));
    }
    return path;
  };

  const walk = (
    entries: readonly SourceEntry[],
    fromFolder: string | undefined,
    folder: NotePath | undefined,
  ): void => {
    for (const entry of entries) {
      const from = fromFolder === undefined ? entry.name : `${fromFolder}/${entry.name}`;
      if (isUnnamable(entry.name)) {
        unnamable.push(from);
        continue;
      }
      const name = entry.name.normalize("NFC");
      const natural = childPath(folder, name);
      if (input.excluded.isExcluded(natural, entry.kind)) {
        excluded.push({ from, kind: entry.kind });
        continue;
      }
      const there = known.get(matchKey(natural));
      if (entry.kind === "folder") {
        if (there?.kind === "folder") {
          walk(entry.children, from, there.path);
          continue;
        }
        const path = there === undefined ? natural : copyPath(folder, name, "folder");
        if (there !== undefined) renamed.push({ from, to: path });
        folders.push(path);
        plan(path, "folder");
        walk(entry.children, from, path);
        continue;
      }
      if (there?.kind === "file" && !there.planned && input.identical.has(from)) {
        skipped.push({ from, to: there.path });
        continue;
      }
      const path = there === undefined ? natural : copyPath(folder, name, "file");
      if (there !== undefined) renamed.push({ from, to: path });
      files.push({ from, to: path, size: entry.size });
      plan(path, "file");
    }
  };
  walk(input.source, undefined, input.target);
  return { folders, files, renamed, skipped, excluded, unnamable };
};

/**
 * The dropped files that land on a file the vault has: whether each is
 * skipped or copied depends on whether their content is the same, so the
 * caller compares these (and only these) before planning.
 */
export const filesToCompare = (
  input: Omit<ImportInput, "identical">,
): readonly { readonly from: string; readonly to: NotePath }[] =>
  planImport({ ...input, identical: { has: () => true } }).skipped;
