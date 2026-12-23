import { err, ok, panic, type Result } from "../../lib/result/index.ts";

declare const notePathBrand: unique symbol;

/**
 * Where an entry sits in the vault: relative to its root, `/`-separated,
 * extension included, for example `日記/2026-12-10.md` (GLOSSARY: 筆記路徑).
 * Folders have one too. Only `parseNotePath` and adapters listing a real
 * vault make them.
 */
export type NotePath = string & { readonly [notePathBrand]: true };

// The messages of defects may end up in a log, so none here holds the path.

/** A string that cannot name anything inside a vault. */
export class InvalidNotePath {
  readonly _tag = "InvalidNotePath";
  constructor(readonly raw: string) {}
}

/**
 * Parses a path from outside (the address bar, a link) into a `NotePath`:
 * non-empty segments, no leading or trailing `/`, no `.` or `..`, no `\`.
 */
export const parseNotePath = (raw: string): Result<NotePath, InvalidNotePath> =>
  isNotePath(raw) ? ok(raw) : err(new InvalidNotePath(raw));

/** A note's path from `raw`: undefined when it is not a path, or names something other than a note. */
export const notePathOf = (raw: string): NotePath | undefined =>
  isNotePath(raw) && isNote(raw) ? raw : undefined;

const isNotePath = (raw: string): raw is NotePath =>
  raw !== "" &&
  !raw.includes("\\") &&
  raw.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");

/** The last segment of a path: the file or folder name. */
export const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** The folder `path` is in, or undefined at the vault's root: `a/b/c.md` → `a/b`. */
export const folderOf = (path: NotePath): NotePath | undefined => {
  const slash = path.lastIndexOf("/");
  if (slash === -1) return undefined;
  const folder = path.slice(0, slash);
  return isNotePath(folder) ? folder : panic("the folder of a note path is not one");
};

/** The path of `name` inside the folder at `parent` (the root when undefined). */
export const childPath = (parent: NotePath | undefined, name: string): NotePath => {
  const path = parent === undefined ? name : `${parent}/${name}`;
  return isNotePath(path) ? path : panic("not a file or folder name");
};

/** Whether `path` is the folder `folder` itself or anything inside it, at any depth. */
export const isWithin = (path: string, folder: NotePath): boolean =>
  path === folder || path.startsWith(`${folder}/`);

/** `path` as seen from inside `folder`: `a/b/c.md` in `a` → `b/c.md`; as it was when not inside it. */
export const pathInside = (path: NotePath, folder: NotePath): string =>
  path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : path;

/**
 * `path` as it is once the file or folder `from` is at `to`: moved along
 * when it is `from` or inside it, as it was otherwise.
 */
export const movedAlong = (path: NotePath, from: NotePath, to: NotePath): NotePath => {
  if (!isWithin(path, from)) return path;
  const moved = `${to}${path.slice(from.length)}`;
  return isNotePath(moved) ? moved : panic("a note path moved to something that is not one");
};

/** Every folder above `path`, outermost first: `a/b/c.md` → `a`, `a/b`. */
export const foldersAbove = (path: NotePath): NotePath[] => {
  const folders: NotePath[] = [];
  for (const segment of path.split("/").slice(0, -1)) {
    folders.push(childPath(folders.at(-1), segment));
  }
  return folders;
};

/** The way down to `folder`: every folder above it, outermost first, then itself: `a/b` → `a`, `a/b`. */
export const foldersTo = (folder: NotePath): NotePath[] => [...foldersAbove(folder), folder];

const NOTE_EXTENSION = ".md";

/** Whether the file at `path` is a note, which Kushi can open: a Markdown file. */
export const isNote = (path: string): boolean => path.endsWith(NOTE_EXTENSION);

/** A note's name as Kushi says it, without `.md`: `散步.md` → `散步`. Other names stay whole. */
export const withoutNoteExtension = (name: string): string =>
  isNote(name) ? name.slice(0, -NOTE_EXTENSION.length) : name;

/** `日記.md` → `日記` and `.md`; a name with no extension, or a dot file, stays whole. */
export const splitExtension = (name: string): readonly [string, string] => {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? [name, ""] : [name.slice(0, dot), name.slice(dot)];
};
