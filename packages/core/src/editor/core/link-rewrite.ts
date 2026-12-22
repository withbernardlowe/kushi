import {
  linkTextOf,
  markdownDestinationPath,
  resolveLink,
  resolveMarkdownDestination,
  type VaultFiles,
} from "../../core/links/index.ts";
import { folderOf, isNote, type NotePath, withoutNoteExtension } from "../../core/vault/index.ts";
import { unreachable } from "../../lib/result/index.ts";
import type { TextRange } from "./inline.ts";
import { BOM, linksIn, type NoteToCheck, withoutBom, type WrittenLink } from "./link-sources.ts";
import { type NoteText, parseNoteText, serializeNoteText } from "./note-text.ts";

/**
 * Rewriting the links of a vault's notes for a move (ADR 0009): every link
 * whose file changes when it is resolved before and after the move is
 * written again to point to the file it pointed to, in the style it was
 * written in. Pure: the caller reads the notes and writes the rewrites.
 */

/** Files moving together, each old path to its new one: a file, or all of a folder's. */
export type Moves = ReadonlyMap<NotePath, NotePath>;

/** One move of the vault, as rewriting its links needs it. */
export type MovePlan = {
  /** The vault's files before the move. */
  readonly before: VaultFiles;
  /** The vault's files after the move (`filesAfterMoves`). */
  readonly after: VaultFiles;
  readonly moves: Moves;
};

/**
 * A range of one line of a note's text to replace: in the lines of the
 * text as it was given (a leading BOM counts as a column of line 0).
 * Never spans lines.
 */
export type Replacement = TextRange & { readonly line: number; readonly text: string };

/** A note whose links change: its path before the move, its new text and what changed. */
export type NoteRewrite = {
  readonly path: NotePath;
  readonly text: string;
  /** In the order they come in the note; none overlap. */
  readonly replacements: readonly Replacement[];
};

/** Where the note writing a link is before and after the move. */
type Writer = { readonly before: NotePath; readonly after: NotePath };

/** Whether a path is written from the note's folder rather than from the vault's root. */
const isRelative = (written: string): boolean =>
  written.startsWith("./") || written.startsWith("../");

/** Whether `written` names `path` from the vault's root, with or without `.md`. */
const namesWhole = (written: string, path: NotePath): boolean => {
  const key = path.toLowerCase();
  return written.toLowerCase() === key || `${written}.md`.toLowerCase() === key;
};

/** `path`, without `.md` if it is a note and `written` left it out. */
const inStyleOf = (written: string, path: NotePath): string =>
  isNote(path) && !written.toLowerCase().endsWith(".md") ? withoutNoteExtension(path) : path;

/**
 * `path`, a path from the vault's root, written from the folder of the note
 * at `writer`: `./` before it when it is in that folder or below, else as
 * many `../` as it climbs, `./` left out when `dotted` is false.
 */
const fromFolderOf = (writer: NotePath, path: string, dotted: boolean): string => {
  const folders = folderOf(writer)?.split("/") ?? [];
  const segments = path.split("/");
  let common = 0;
  while (
    common < folders.length &&
    common < segments.length - 1 &&
    folders[common] === segments[common]
  ) {
    common += 1;
  }
  const rest = segments.slice(common).join("/");
  const climbs = folders.length - common;
  if (climbs > 0) return "../".repeat(climbs) + rest;
  return dotted ? `./${rest}` : rest;
};

/** Characters a link between `[[` and `]]` cannot hold in the path it writes. */
const NOT_IN_WIKI_LINK = /[#|[\]^]/;

/**
 * What to write in place of `written`, what a `[[ ]]` or `![[ ]]` names
 * its file by, so it points to the file it pointed to before the move:
 * undefined when it needs no change or pointed to no file. Written as a
 * name alone, it is written again the shortest way that tells the file
 * apart (`linkTextOf`); as a path from the vault's root, as the new whole
 * path; as a path from the note's folder, from the folder the note is in
 * after the move. A path leaves out `.md` if it did.
 */
const rewriteWiki = (plan: MovePlan, writer: Writer, written: string): string | undefined => {
  const target = resolveLink(plan.before, writer.before, written);
  if (target === undefined) return undefined;
  const moved = plan.moves.get(target) ?? target;
  if (resolveLink(plan.after, writer.after, written) === moved) return undefined;
  const path = inStyleOf(written, moved);
  const inStyle = isRelative(written)
    ? [fromFolderOf(writer.after, path, true)]
    : written.includes("/")
      ? [path]
      : [];
  // Should the style point elsewhere (`x.png` beside `x.png.md`), the shortest way, then the whole path.
  return [...inStyle, linkTextOf(plan.after, moved), withoutNoteExtension(moved), moved].find(
    (text) => !NOT_IN_WIKI_LINK.test(text) && resolveLink(plan.after, writer.after, text) === moved,
  );
};

/**
 * How a standard Markdown destination escapes its characters: `all` every
 * character but ASCII letters, digits and the few a path keeps, as
 * `encodeURI` does; `ascii` only the ASCII characters a destination cannot
 * hold as they are, such as a space; `wrapped` only those `<` `>` cannot.
 */
type Escaping = "all" | "ascii" | "wrapped";

/** A control character, which no destination holds as it is. */
const isControl = (char: string): boolean => char < " " || char === "\u007f";

/** Whether `escaping` writes `char` as `%XX`. */
const escapes: Record<Escaping, (char: string) => boolean> = {
  all: (char) => !/[\w\-.~!$&'*+,;=:@/]/u.test(char),
  ascii: (char) => isControl(char) || ' "%<>#\\()^`{|}'.includes(char),
  wrapped: (char) => isControl(char) || "<>#\\".includes(char),
};

/** `path` with what `escaping` escapes written as `%XX`. */
const escaped = (path: string, escaping: Escaping): string =>
  Array.from(path, (char) => (escapes[escaping](char) ? encodeURIComponent(char) : char)).join("");

/** How to escape a new path for a destination written as `written`. */
const escapingOf = (written: string, wrapped: boolean): Escaping => {
  if (/%[\dA-Fa-f]{2}/.test(written))
    return Array.from(written).some((char) => char > "\u007f") ? "ascii" : "all";
  return wrapped ? "wrapped" : "ascii";
};

/**
 * What to write in place of `written`, the path of a standard Markdown
 * destination before any `#heading`, inside its `<` `>` when `wrapped`:
 * undefined when it needs no change or pointed to no file. A path from the
 * note's folder (written with `./` or `../`, or found only from there) is
 * written from the folder the note is in after the move, any other as the
 * new whole path; `.md` is left out if it was, and `%XX` written as it was.
 */
const rewriteMarkdown = (
  plan: MovePlan,
  writer: Writer,
  written: string,
  wrapped: boolean,
): string | undefined => {
  const target = resolveMarkdownDestination(plan.before, writer.before, written);
  if (target === undefined) return undefined;
  const moved = plan.moves.get(target) ?? target;
  if (resolveMarkdownDestination(plan.after, writer.after, written) === moved) return undefined;
  const decoded = markdownDestinationPath(written);
  const path = inStyleOf(decoded, moved);
  const inStyle = isRelative(decoded)
    ? [fromFolderOf(writer.after, path, true)]
    : namesWhole(decoded, target)
      ? [path]
      : [fromFolderOf(writer.after, path, false), path];
  const escaping = escapingOf(written, wrapped);
  return [...inStyle, moved]
    .map((text) => escaped(text, escaping))
    .find((text) => resolveMarkdownDestination(plan.after, writer.after, text) === moved);
};

/** What to write in place of what a link names its file by; undefined to leave it as it is. */
const rewriteSource = (
  plan: MovePlan,
  writer: Writer,
  { source, written }: WrittenLink,
): string | undefined => {
  switch (source.syntax) {
    case "wiki":
      return rewriteWiki(plan, writer, written);
    case "markdown":
      return rewriteMarkdown(plan, writer, written, source.wrapped);
    default:
      return unreachable(source);
  }
};

/** The replacements for the links of `note`, which `writer` wrote. */
const replacementsIn = (plan: MovePlan, writer: Writer, note: NoteText): Replacement[] =>
  linksIn(note).flatMap((link) => {
    const text = rewriteSource(plan, writer, link);
    return text === undefined ? [] : [{ line: link.line, ...link.source.range, text }];
  });

/**
 * `note` with `replacements` made, each within its line; those on a line
 * must come in the order they are on it, none overlapping.
 */
export const withReplacements = (
  note: NoteText,
  replacements: readonly Replacement[],
): NoteText => ({
  lines: note.lines.map((line, index) => {
    let { text } = line;
    const onLine = replacements.filter((replacement) => replacement.line === index);
    for (const { from, to, text: inserted } of onLine.toReversed()) {
      text = text.slice(0, from) + inserted + text.slice(to);
    }
    return { ...line, text };
  }),
});

/**
 * The replacements that keep the links of the note at `path` (before the
 * move), whose text is `text`, pointing to the files they pointed to.
 * Only links drawn as links count: none in a code block, a code span or
 * the frontmatter. A link that pointed to no file stays as it is.
 */
export const linkReplacements = (plan: MovePlan, path: NotePath, text: string): Replacement[] => {
  const bom = text.startsWith(BOM) ? BOM.length : 0;
  const writer = { before: path, after: plan.moves.get(path) ?? path };
  return replacementsIn(plan, writer, parseNoteText(withoutBom(text))).map((replacement) =>
    replacement.line === 0 && bom > 0
      ? { ...replacement, from: replacement.from + bom, to: replacement.to + bom }
      : replacement,
  );
};

/**
 * The name a link and the files it may point to share: the last segment of
 * a path (after `.` and `..` are taken), without regard to case, `.md`
 * taken off its end as often as it is there. A link points to a file only
 * when both have the same name, so a move changes the links of a note only
 * if the note moves or one of its links has the name of a file that moves.
 */
export const linkNameOf = (path: string): string => {
  const segments: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "..") segments.pop();
    else if (segment !== "." && segment !== "") segments.push(segment);
  }
  let name = (segments.at(-1) ?? "").toLowerCase();
  while (name.endsWith(".md")) name = name.slice(0, -".md".length);
  return name;
};

/**
 * The names (`linkNameOf`) of the files the links of `text`, a note's
 * text, are written to point to: the links drawn as links, as
 * `rewriteLinks` reads them, whether or not a file is there.
 */
export const linkNamesIn = (text: string): Set<string> =>
  new Set(
    linksIn(parseNoteText(withoutBom(text))).map(({ source, written }) =>
      linkNameOf(source.syntax === "markdown" ? markdownDestinationPath(written) : written),
    ),
  );

/**
 * The notes of `notes` whose links a move changes, rewritten so every link
 * that pointed to a file still points to it (ADR 0009); every other byte
 * stays as it was. A note none of whose links change is left out.
 */
export const rewriteLinks = (plan: MovePlan, notes: Iterable<NoteToCheck>): NoteRewrite[] => {
  const rewrites: NoteRewrite[] = [];
  for (const { path, text } of notes) {
    const replacements = linkReplacements(plan, path, text);
    if (replacements.length === 0) continue;
    rewrites.push({
      path,
      text: serializeNoteText(withReplacements(parseNoteText(text), replacements)),
      replacements,
    });
  }
  return rewrites;
};
