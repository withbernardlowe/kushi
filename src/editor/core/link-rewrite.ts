import { linkTextOf, resolveLink, type VaultFiles } from "../../core/links/index.ts";
import { type NotePath, withoutNoteExtension } from "../../core/vault/index.ts";
import { unreachable } from "../../lib/result/index.ts";
import type { TextRange } from "./inline.ts";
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
 * it alone (no heading, alias or size), and how the link is written. Only
 * `[[ ]]` and `![[ ]]` for now; standard Markdown links will be another
 * syntax, rewritten their own way.
 */
type LinkSource = { readonly range: TextRange; readonly syntax: "wiki" };

/** The link sources of a line, in the order they are written. */
const linkSourcesOf = (text: string, description: LineDescription): LinkSource[] => {
  const ranges: TextRange[] = [];
  const links = new Set(description.spans.flatMap((span) => (span.link ? [span.link] : [])));
  for (const link of links) {
    if (link.kind !== "internal") continue;
    // An internal link's destination holds its headings too: `想法#第一節`.
    const { from, to } = link.destination;
    const heading = text.indexOf("#", from);
    ranges.push({ from, to: heading === -1 || heading > to ? to : heading });
  }
  for (const span of description.spans) {
    if (span.embed?.syntax === "wiki") ranges.push(span.embed.destination);
  }
  for (const embed of description.fileEmbeds ?? []) ranges.push(embed.destination);
  return ranges
    .filter((range) => range.to > range.from)
    .toSorted((a, b) => a.from - b.from)
    .map((range) => ({ range, syntax: "wiki" }));
};

/** Characters a link between `[[` and `]]` cannot hold in the path it writes. */
const NOT_IN_WIKI_LINK = /[#|[\]^]/;

/**
 * What to write in place of `written`, what a `[[ ]]` or `![[ ]]` names
 * its file by, so it points to the file it pointed to before the move:
 * undefined when it needs no change or pointed to no file. Written as a
 * name alone, it is written again the shortest way that tells the file
 * apart (`linkTextOf`). Written as a path, it is left for now.
 */
const rewriteWiki = (plan: MovePlan, writer: Writer, written: string): string | undefined => {
  if (written.includes("/")) return undefined;
  const target = resolveLink(plan.before, writer.before, written);
  if (target === undefined) return undefined;
  const moved = plan.moves.get(target) ?? target;
  if (resolveLink(plan.after, writer.after, written) === moved) return undefined;
  // Should the shortest way point elsewhere (`x.png` beside `x.png.md`), the whole path.
  return [linkTextOf(plan.after, moved), withoutNoteExtension(moved), moved].find(
    (text) => !NOT_IN_WIKI_LINK.test(text) && resolveLink(plan.after, writer.after, text) === moved,
  );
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
    default:
      return unreachable(source.syntax);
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

/** `note` with `replacements` made, each within its line. */
const replaced = (note: NoteText, replacements: readonly Replacement[]): NoteText => ({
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
      text: serializeNoteText(replaced(parseNoteText(text), replacements)),
      replacements,
    });
  }
  return rewrites;
};
