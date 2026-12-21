import { err, ok, type Result } from "../../lib/result/index.ts";
import { checkEntryName, NameTaken, type NameProblem } from "./entry-name.ts";
import { matchKey } from "./match-key.ts";
import { childPath, folderOf, isNote, nameOf, type NotePath } from "./note-path.ts";
import type { VaultEntry } from "./vault.ts";

const sameName = (a: string, b: string): boolean => matchKey(a) === matchKey(b);

/**
 * Where a note created from the quick switcher goes, given what was
 * `typed` and the note open now (`current`, if any), in the vault as last
 * listed (`tree`). A name alone goes in the folder of the open note, or at
 * the top; a path with `/` counts from the top, its missing folders to be
 * created along with the note. `.md` is added unless typed. Each name in
 * it is checked as the rename box checks one: a note already there, or a
 * file standing where a folder goes, in any case or width (`matchKey`), is
 * NameTaken. A folder typed in another case or width is the one already there.
 */
export const newNotePath = (
  typed: string,
  current: NotePath | undefined,
  tree: readonly VaultEntry[],
): Result<NotePath, NameProblem> => {
  const trimmed = typed.trim();
  const segments = trimmed.split("/");
  const last = segments.pop() ?? "";
  let folder = trimmed.includes("/") || current === undefined ? undefined : folderOf(current);
  let children = folder === undefined ? tree : childrenOf(tree, folder);
  for (const segment of segments) {
    const existing = children.find((child) => sameName(child.name, segment));
    if (existing?.kind === "folder") {
      folder = existing.path;
      children = existing.children;
      continue;
    }
    if (existing !== undefined) return err(new NameTaken(existing.name));
    const checked = checkEntryName(segment, []);
    if (checked._tag === "Err") return checked;
    folder = childPath(folder, segment);
    children = [];
  }
  const checked = checkEntryName(
    isNote(last) || last.trim() === "" ? last : `${last}.md`,
    children.map((child) => child.name),
  );
  if (checked._tag === "Err") return checked;
  return ok(childPath(folder, checked.value));
};

/** What is in the folder at `folder` of `tree`; nothing when it is not there. */
const childrenOf = (tree: readonly VaultEntry[], folder: NotePath): readonly VaultEntry[] => {
  let children = tree;
  for (const segment of folder.split("/")) {
    const found = children.find((child) => child.kind === "folder" && child.name === segment);
    if (found?.kind !== "folder") return [];
    children = found.children;
  }
  return children;
};

/** The name a note made from the file tree's 新增筆記 has until it is named. */
const UNTITLED = "未命名";

/**
 * Where the file tree's 新增筆記 makes a note in `folder` (the root when
 * undefined): the first of 未命名.md, 未命名 2.md, 未命名 3.md… that no
 * entry of the folder in `tree`, nor any path in `tried`, has in any case
 * or width (`matchKey`).
 */
export const untitledNotePath = (
  folder: NotePath | undefined,
  tree: readonly VaultEntry[],
  tried: readonly NotePath[] = [],
): NotePath => {
  const inFolder = folder === undefined ? tree : childrenOf(tree, folder);
  const taken = new Set(
    [...inFolder.map((entry) => entry.name), ...tried.map((path) => nameOf(path))].map(matchKey),
  );
  for (let number = 1; ; number += 1) {
    const name = number === 1 ? `${UNTITLED}.md` : `${UNTITLED} ${number}.md`;
    if (!taken.has(matchKey(name))) return childPath(folder, name);
  }
};
