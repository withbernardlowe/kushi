import {
  linkTextOf,
  markdownDestinationPath,
  resolveLink,
  resolveMarkdownDestination,
  type VaultFiles,
} from "../../core/links/index.ts";
import { folderOf, isNote, type NotePath, withoutNoteExtension } from "../../core/vault/index.ts";
import { unreachable } from "../../lib/result/index.ts";
import { SCHEME, type TextRange } from "./inline.ts";
import type { LineDescription } from "./line-description.ts";
import { describeNoteLine } from "./note-context.ts";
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

/** A note whose links to check: its path before the move and its text as read. */
export type NoteToCheck = { readonly path: NotePath; readonly text: string };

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

/**
 * Where a link names its file: the range of its line holding that part of
 * it alone (no heading, alias, size, title or `<` `>`), and how the link is
 * written: `[[ ]]` and `![[ ]]`, or a standard Markdown link or image,
 * whose destination may be wrapped in `<` `>`.
 */
type LinkSource =
  | { readonly range: TextRange; readonly syntax: "wiki" }
  | { readonly range: TextRange; readonly syntax: "markdown"; readonly wrapped: boolean };

/** The part of `text[from, to)` before its first `#`: a link's path without its heading. */
const beforeHeading = (text: string, from: number, to: number): TextRange => {
  const heading = text.indexOf("#", from);
  return { from, to: heading === -1 || heading > to ? to : heading };
};

/**
 * The source of a standard Markdown link or image whose destination is
 * `destination`: the path before any `#heading`, inside any `<` `>`.
 * Undefined for a URL with a scheme, which points to no file of the vault.
 */
const markdownSource = (text: string, destination: TextRange): LinkSource | undefined => {
  const wrapped = text[destination.from] === "<";
  const from = wrapped ? destination.from + 1 : destination.from;
  const end = wrapped ? destination.to - 1 : destination.to;
  const range = beforeHeading(text, from, end);
  if (SCHEME.test(text.slice(range.from, range.to))) return undefined;
  return { range, syntax: "markdown", wrapped };
};

/** The link sources of a line, in the order they are written. */
const linkSourcesOf = (text: string, description: LineDescription): LinkSource[] => {
  const sources: LinkSource[] = [];
  const wiki = (range: TextRange) => sources.push({ range, syntax: "wiki" });
  const markdown = (destination: TextRange) => {
    const source = markdownSource(text, destination);
    if (source !== undefined) sources.push(source);
  };
  const links = new Set(description.spans.flatMap((span) => (span.link ? [span.link] : [])));
  for (const link of links) {
    if (link.kind === "external") {
      // A bare URL is its own destination; it is never a path.
      if (link.destination.from !== link.from) markdown(link.destination);
      continue;
    }
    // An internal link's destination holds its headings too: `想法#第一節`.
    wiki(beforeHeading(text, link.destination.from, link.destination.to));
  }
  for (const span of description.spans) {
    if (span.embed?.syntax === "wiki") wiki(span.embed.destination);
    if (span.embed?.syntax === "markdown") markdown(span.embed.destination);
  }
  for (const embed of description.fileEmbeds ?? []) wiki(embed.destination);
  return sources
    .filter((source) => source.range.to > source.range.from)
    .toSorted((a, b) => a.range.from - b.range.from);
};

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

/** What to write in place of `source`, written in `line`; undefined to leave it as it is. */
const rewriteSource = (
  plan: MovePlan,
  writer: Writer,
  line: string,
  source: LinkSource,
): string | undefined => {
  const written = line.slice(source.range.from, source.range.to);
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
  note.lines.flatMap((line, index) =>
    linkSourcesOf(line.text, describeNoteLine(note, index)).flatMap((source) => {
      const text = rewriteSource(plan, writer, line.text, source);
      return text === undefined ? [] : [{ line: index, ...source.range, text }];
    }),
  );

const BOM = "﻿";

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
  return replacementsIn(plan, writer, parseNoteText(text.slice(bom))).map((replacement) =>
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
export const linkNamesIn = (text: string): Set<string> => {
  const note = parseNoteText(text.startsWith(BOM) ? text.slice(BOM.length) : text);
  const names = new Set<string>();
  note.lines.forEach((line, index) => {
    for (const source of linkSourcesOf(line.text, describeNoteLine(note, index))) {
      const written = line.text.slice(source.range.from, source.range.to);
      names.add(
        linkNameOf(source.syntax === "markdown" ? markdownDestinationPath(written) : written),
      );
    }
  });
  return names;
};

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
