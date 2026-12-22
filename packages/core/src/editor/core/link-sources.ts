import {
  resolveLink,
  resolveMarkdownDestination,
  type VaultFiles,
} from "../../core/links/index.ts";
import type { NotePath } from "../../core/vault/index.ts";
import { unreachable } from "../../lib/result/index.ts";
import { SCHEME, type TextRange } from "./inline.ts";
import type { LineDescription } from "./line-description.ts";
import { describeNoteLine } from "./note-context.ts";
import type { NoteText } from "./note-text.ts";

/**
 * Finding the links of a note as they are drawn, for what reads the notes
 * of a whole vault: rewriting links for a move (link-rewrite.ts) and
 * finding the notes linking to a file (linking-notes.ts).
 */

/** A note whose links to check: its path (for a move, the one before it) and its text as read. */
export type NoteToCheck = { readonly path: NotePath; readonly text: string };

export const BOM = "﻿";

/** `text`, a note's text as read, without its leading BOM, which would hide its frontmatter. */
export const withoutBom = (text: string): string =>
  text.startsWith(BOM) ? text.slice(BOM.length) : text;

/**
 * Where a link names its file: the range of its line holding that part of
 * it alone (no heading, alias, size, title or `<` `>`), and how the link is
 * written: `[[ ]]` and `![[ ]]`, or a standard Markdown link or image,
 * whose destination may be wrapped in `<` `>`.
 */
export type LinkSource =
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

/** A link of a note: its line, its source and what it names its file by, as written. */
export type WrittenLink = {
  readonly line: number;
  readonly source: LinkSource;
  readonly written: string;
};

/**
 * The links of `note`, in the order they come in it. Only links drawn as
 * links count: none in a code block, a code span or the frontmatter.
 */
export const linksIn = (note: NoteText): WrittenLink[] =>
  note.lines.flatMap(({ text }, line) =>
    linkSourcesOf(text, describeNoteLine(note, line)).map((source) => ({
      line,
      source,
      written: text.slice(source.range.from, source.range.to),
    })),
  );

/** The file `link`, written in the note at `writer`, points to; undefined when it points to none. */
export const targetOf = (
  files: VaultFiles,
  writer: NotePath,
  { source, written }: WrittenLink,
): NotePath | undefined => {
  switch (source.syntax) {
    case "wiki":
      return resolveLink(files, writer, written);
    case "markdown":
      return resolveMarkdownDestination(files, writer, written);
    default:
      return unreachable(source);
  }
};
