import { match, tryCatch } from "../../lib/result/index.ts";
import { folderOf, nameOf, type NotePath } from "../vault/index.ts";
import type { LinkTarget, VaultFiles } from "./vault-files.ts";

/**
 * Every file of a listing by its whole path and by its name, both without
 * regard to case, so resolving a link is a lookup rather than a scan: an
 * embed is resolved on every render. Built once per listing (`vaultFilesOf`).
 */
export type LinkIndex = {
  readonly byPath: ReadonlyMap<string, NotePath>;
  /** Of the files sharing a name, the one a name alone points to (`isPreferred`). */
  readonly byName: ReadonlyMap<string, NotePath>;
};

/** Obsidian tells paths and names apart without regard to case. */
const keyOf = (text: string): string => text.toLowerCase();

/** Whether a name alone should point to `a` rather than `b`: the shorter path, then the first in dictionary order. */
const isPreferred = (a: NotePath, b: NotePath): boolean =>
  a.length !== b.length ? a.length < b.length : a < b;

const keep = (map: Map<string, NotePath>, key: string, path: NotePath) => {
  const kept = map.get(key);
  if (kept === undefined || isPreferred(path, kept)) map.set(key, path);
};

/** The index of `targets`, built once per listing (`vaultFilesOf`). */
export const buildLinkIndex = (targets: readonly LinkTarget[]): LinkIndex => {
  const byPath = new Map<string, NotePath>();
  const byName = new Map<string, NotePath>();
  for (const { path } of targets) {
    keep(byPath, keyOf(path), path);
    keep(byName, keyOf(nameOf(path)), path);
  }
  return { byPath, byName };
};

/** A note is found without `.md` as well as with it; a note first, as Obsidian writes links to notes without it. */
const lookUp = (map: ReadonlyMap<string, NotePath>, written: string): NotePath | undefined =>
  map.get(keyOf(`${written}.md`)) ?? map.get(keyOf(written));

/** Whether `destination` is written from the note's folder rather than from the vault's root. */
const isRelative = (destination: string): boolean =>
  destination.startsWith("./") || destination.startsWith("../");

/**
 * `destination` written from the folder of the note at `from`, as a path
 * from the vault's root; undefined when it climbs above the root.
 */
const fromNoteFolder = (from: NotePath, destination: string): string | undefined => {
  const segments = folderOf(from)?.split("/") ?? [];
  for (const segment of destination.split("/")) {
    if (segment === ".") continue;
    if (segment !== "..") segments.push(segment);
    else if (segments.pop() === undefined) return undefined;
  }
  return segments.join("/");
};

/**
 * The file an internal link or an embed written in the note at `from`
 * points to, or undefined when no file of `files` is there (ADR 0007):
 * a path starting with `./` or `../` from the note's folder, another path
 * from the vault's root, a name alone anywhere in the vault. `destination`
 * is what is written between `[[` and `]]`, without a heading or a display
 * text. The reverse of `linkTextOf`.
 */
export const resolveLink = (
  files: VaultFiles,
  from: NotePath,
  destination: string,
): NotePath | undefined => {
  const { byPath, byName } = files.linkIndex;
  if (isRelative(destination)) {
    const path = fromNoteFolder(from, destination);
    return path === undefined ? undefined : lookUp(byPath, path);
  }
  return lookUp(destination.includes("/") ? byPath : byName, destination);
};

/** Text whose `%XX` escapes are not valid UTF-8, which `decodeURIComponent` refuses. */
class MalformedEscape {
  readonly _tag = "MalformedEscape";
  constructor(readonly cause: unknown) {}
}

/** `text` with its `%XX` escapes decoded; as written when they are not valid UTF-8. */
export const percentDecoded = (text: string): string =>
  match(
    tryCatch(
      () => decodeURIComponent(text),
      (cause) => new MalformedEscape(cause),
    ),
    { Ok: ({ value }) => value, Err: () => text },
  );

/** `destination` without the `<>` CommonMark lets a destination holding spaces be wrapped in. */
const unwrapped = (destination: string): string =>
  destination.startsWith("<") && destination.endsWith(">") ? destination.slice(1, -1) : destination;

/**
 * The path the destination of a standard Markdown image, `![…](destination)`,
 * writes: unwrapped from `<>`, its `%XX` escapes decoded.
 */
export const markdownDestinationPath = (destination: string): string =>
  percentDecoded(unwrapped(destination));

/**
 * The file the destination of a standard Markdown image, `![…](destination)`,
 * written in the note at `from` points to, or undefined when no file of
 * `files` is there. Wrapped in `<>` or not, `%XX` escapes decoded; a path
 * starting with `./` or `../` from the note's folder, any other from the
 * vault's root first, then from the note's folder. `destination` is
 * without a title.
 */
export const resolveMarkdownDestination = (
  files: VaultFiles,
  from: NotePath,
  destination: string,
): NotePath | undefined => {
  const written = markdownDestinationPath(destination);
  const fromFolder = fromNoteFolder(from, written);
  const fromNote =
    fromFolder === undefined ? undefined : lookUp(files.linkIndex.byPath, fromFolder);
  return isRelative(written) ? fromNote : (lookUp(files.linkIndex.byPath, written) ?? fromNote);
};
