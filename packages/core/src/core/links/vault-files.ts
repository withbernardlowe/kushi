import {
  compareNames,
  isNote,
  isDotEntry,
  matchKey,
  nameOf,
  type NotePath,
  type VaultEntry,
  withoutNoteExtension,
} from "../vault/index.ts";
import { buildLinkIndex, type LinkIndex } from "./link-resolve.ts";
import { countNames } from "./link-text.ts";
import { buildMatchIndex, type MatchIndex } from "./match-index.ts";
import { searchKey } from "./search-key.ts";

/**
 * Where a name a file can be linked by comes from. Only its file name for
 * now; a note's frontmatter `title` or `aliases` will add sources of their own.
 */
export type LinkNameSource = "fileName";

/** A name a file can be found and linked by, as shown in the link suggestions. */
export type LinkName = {
  readonly text: string;
  readonly source: LinkNameSource;
  /** `text` as matched, worked out once per listing rather than on each key. */
  readonly key: string;
  /** `text` as searched (`searchKey`), worked out once per listing. */
  readonly searchKey: string;
};

/** A file a link can point to, with every name it can be found by. */
export type LinkTarget = {
  readonly path: NotePath;
  readonly names: readonly LinkName[];
  /** `path` as matched (a note's without `.md`), worked out once per listing. */
  readonly pathKey: string;
  /** `path` as searched (`searchKey`, a note's without `.md`), worked out once per listing. */
  readonly pathSearchKey: string;
};

/**
 * Every file of a listed vault, flat, as the link suggestions and link text
 * read it: built once each time the vault is listed (ADR 0006), so typing
 * only ever searches memory.
 */
export type VaultFiles = {
  /** Every file, dot entries and what is in dot folders left out, names in natural order. */
  readonly targets: readonly LinkTarget[];
  /** `targets` indexed for a search, built with the listing so the first key typed after `[[` does not wait for it. */
  readonly matchIndex: MatchIndex;
  /** How many files have each name, which tells when a link needs the whole path. */
  readonly nameCounts: ReadonlyMap<string, number>;
  /** Every file by its path and its name, which a link is resolved against. */
  readonly linkIndex: LinkIndex;
};

const linkNameOfFile = (fileName: string): LinkName => {
  const text = withoutNoteExtension(fileName);
  return { text, source: "fileName", key: matchKey(text), searchKey: searchKey(text) };
};

const targetAt = (path: NotePath): LinkTarget => ({
  path,
  names: [linkNameOfFile(nameOf(path))],
  pathKey: matchKey(withoutNoteExtension(path)),
  pathSearchKey: searchKey(withoutNoteExtension(path)),
});

const filesIn = (entries: readonly VaultEntry[]): LinkTarget[] =>
  entries.flatMap((entry): LinkTarget[] => {
    if (isDotEntry(entry.name)) return [];
    if (entry.kind === "folder") return filesIn(entry.children);
    return [targetAt(entry.path)];
  });

const firstName = (target: LinkTarget): string => target.names[0]?.text ?? "";

const filesOfTargets = (targets: readonly LinkTarget[]): VaultFiles => {
  const sorted = targets.toSorted(
    (a, b) => compareNames(firstName(a), firstName(b)) || compareNames(a.path, b.path),
  );
  return {
    targets: sorted,
    matchIndex: buildMatchIndex(sorted),
    nameCounts: countNames(sorted),
    linkIndex: buildLinkIndex(sorted),
  };
};

/** The files of a vault from its listed tree (`Vault.listTree`). */
export const vaultFilesOf = (tree: readonly VaultEntry[]): VaultFiles =>
  filesOfTargets(filesIn(tree));

/**
 * The files of a vault from the paths of its files, as a server lists
 * them: what is in a dot folder, or is a dot file, is left out, as
 * `vaultFilesOf` leaves it out of a tree.
 */
export const vaultFilesOfPaths = (paths: readonly NotePath[]): VaultFiles =>
  filesOfTargets(
    paths.filter((path) => !path.split("/").some(isDotEntry)).map((path) => targetAt(path)),
  );

/**
 * The files of a vault once each file `moves` names (old path → new path)
 * has moved, every other file where it was: what a link will resolve
 * against after a move, worked out before the move is made.
 */
export const filesAfterMoves = (
  files: VaultFiles,
  moves: ReadonlyMap<NotePath, NotePath>,
): VaultFiles =>
  filesOfTargets(
    files.targets.map((target) => {
      const moved = moves.get(target.path);
      return moved === undefined ? target : targetAt(moved);
    }),
  );

/**
 * Whether a note in `files` is named exactly what was `typed`, as matched
 * (`matchKey`): a name alone against each note's name, a name with `/`
 * against its path from the top. Spaces around it and `.md` after it do
 * not count. The quick switcher offers to create a note only when none is.
 */
export const hasNoteNamed = (files: VaultFiles, typed: string): boolean => {
  const key = matchKey(withoutNoteExtension(typed.trim()));
  if (key === "") return false;
  const byPath = key.includes("/");
  return files.targets.some(
    (target) =>
      isNote(target.path) &&
      (byPath ? target.pathKey === key : target.names.some((name) => name.key === key)),
  );
};
